#!/usr/bin/env python3
"""Isolated single-item FreeDesktop Secret Service D-Bus proxy for SWE-bench bwrap."""

import argparse
import ctypes
import importlib
import signal
import sys
import time

import gi

gi.require_version("Gio", "2.0")
gi.require_version("GLib", "2.0")

GLib = importlib.import_module("gi.repository.GLib")
Gio = importlib.import_module("gi.repository.Gio")

BUS_NAME = "org.freedesktop.secrets"
SERVICE_PATH = "/org/freedesktop/secrets"
PROXY_COLLECTION = "/org/freedesktop/secrets/collection/konoha"
PROXY_ALIAS = "/org/freedesktop/secrets/aliases/default"
PROXY_ITEM = "/org/freedesktop/secrets/collection/konoha/item0"
SESSION_PREFIX = "/org/freedesktop/secrets/session/s"
ALLOWED_ATTRS = {"service": "gemini", "username": "antigravity"}

ERR_NO_SUCH = "org.freedesktop.Secret.Error.NoSuchObject"
ERR_NOT_SUP = "org.freedesktop.DBus.Error.NotSupported"
ERR_FAILED = "org.freedesktop.DBus.Error.Failed"

SERVICE_XML = """<node>
  <interface name="org.freedesktop.Secret.Service">
    <method name="OpenSession">
      <arg type="s" name="algorithm" direction="in"/>
      <arg type="v" name="input" direction="in"/>
      <arg type="v" name="output" direction="out"/>
      <arg type="o" name="result" direction="out"/>
    </method>
    <method name="CreateCollection">
      <arg type="a{sv}" name="properties" direction="in"/>
      <arg type="s" name="alias" direction="in"/>
      <arg type="o" name="collection" direction="out"/>
      <arg type="o" name="prompt" direction="out"/>
    </method>
    <method name="SearchItems">
      <arg type="a{ss}" name="attributes" direction="in"/>
      <arg type="ao" name="unlocked" direction="out"/>
      <arg type="ao" name="locked" direction="out"/>
    </method>
    <method name="Unlock">
      <arg type="ao" name="objects" direction="in"/>
      <arg type="ao" name="unlocked" direction="out"/>
      <arg type="o" name="prompt" direction="out"/>
    </method>
    <method name="Lock">
      <arg type="ao" name="objects" direction="in"/>
      <arg type="ao" name="locked" direction="out"/>
      <arg type="o" name="Prompt" direction="out"/>
    </method>
    <method name="LockService"/>
    <method name="ChangeLock">
      <arg type="o" name="collection" direction="in"/>
      <arg type="o" name="prompt" direction="out"/>
    </method>
    <method name="GetSecrets">
      <arg type="ao" name="items" direction="in"/>
      <arg type="o" name="session" direction="in"/>
      <arg type="a{o(oayays)}" name="secrets" direction="out"/>
    </method>
    <method name="ReadAlias">
      <arg type="s" name="name" direction="in"/>
      <arg type="o" name="collection" direction="out"/>
    </method>
    <method name="SetAlias">
      <arg type="s" name="name" direction="in"/>
      <arg type="o" name="collection" direction="in"/>
    </method>
    <property type="ao" name="Collections" access="read"/>
  </interface>
</node>"""

COLLECTION_XML = """<node>
  <interface name="org.freedesktop.Secret.Collection">
    <method name="Delete">
      <arg type="o" name="prompt" direction="out"/>
    </method>
    <method name="SearchItems">
      <arg type="a{ss}" name="attributes" direction="in"/>
      <arg type="ao" name="results" direction="out"/>
    </method>
    <method name="CreateItem">
      <arg type="a{sv}" name="properties" direction="in"/>
      <arg type="(oayays)" name="secret" direction="in"/>
      <arg type="b" name="replace" direction="in"/>
      <arg type="o" name="item" direction="out"/>
      <arg type="o" name="prompt" direction="out"/>
    </method>
    <property type="ao" name="Items" access="read"/>
    <property type="s" name="Label" access="read"/>
    <property type="b" name="Locked" access="read"/>
    <property type="t" name="Created" access="read"/>
    <property type="t" name="Modified" access="read"/>
  </interface>
</node>"""

ITEM_XML = """<node>
  <interface name="org.freedesktop.Secret.Item">
    <method name="Delete">
      <arg type="o" name="Prompt" direction="out"/>
    </method>
    <method name="GetSecret">
      <arg type="o" name="session" direction="in"/>
      <arg type="(oayays)" name="secret" direction="out"/>
    </method>
    <method name="SetSecret">
      <arg type="(oayays)" name="secret" direction="in"/>
    </method>
    <property type="b" name="Locked" access="read"/>
    <property type="a{ss}" name="Attributes" access="read"/>
    <property type="s" name="Label" access="read"/>
    <property type="s" name="Type" access="read"/>
    <property type="t" name="Created" access="read"/>
    <property type="t" name="Modified" access="read"/>
  </interface>
</node>"""

SESSION_XML = """<node>
  <interface name="org.freedesktop.Secret.Session">
    <method name="Close"/>
  </interface>
</node>"""


class DbusPolicyError(Exception):
    """Explicit D-Bus error raised when a call violates sandbox keyring policy."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def set_parent_death_signal() -> None:
    if sys.platform.startswith("linux"):
        ctypes.CDLL("libc.so.6").prctl(1, signal.SIGTERM)


class KeyringProxy:
    """Single-item FreeDesktop Secret Service proxy enforcing strict allowlist isolation."""

    def __init__(self, private_bus: str, host_bus: str) -> None:
        self.private_addr = private_bus
        self.host_addr = host_bus
        self._host_conn = None
        self._priv_conn = None
        self._host_item_path = None
        self._sessions = {}
        self._session_regs = {}
        self._next_session_id = 0
        self._loop = GLib.MainLoop()

        self._service_iface = Gio.DBusNodeInfo.new_for_xml(SERVICE_XML).interfaces[0]
        self._col_iface = Gio.DBusNodeInfo.new_for_xml(COLLECTION_XML).interfaces[0]
        self._item_iface = Gio.DBusNodeInfo.new_for_xml(ITEM_XML).interfaces[0]
        self._session_iface = Gio.DBusNodeInfo.new_for_xml(SESSION_XML).interfaces[0]
        self._service_handlers = {
            "ReadAlias": self._svc_read_alias,
            "SearchItems": self._svc_search_items,
            "OpenSession": self._svc_open_session,
            "Unlock": self._svc_unlock,
            "GetSecrets": self._svc_get_secrets,
        }

    def _host(self):
        if self._host_conn is None:
            flags = (
                Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT
                | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
            )
            self._host_conn = Gio.DBusConnection.new_for_address_sync(
                self.host_addr, flags, None, None
            )
        return self._host_conn

    def _host_default_collection(self) -> str:
        col = (
            self._host()
            .call_sync(
                BUS_NAME,
                SERVICE_PATH,
                "org.freedesktop.Secret.Service",
                "ReadAlias",
                GLib.Variant("(s)", ("default",)),
                GLib.VariantType("(o)"),
                Gio.DBusCallFlags.NONE,
                5000,
                None,
            )
            .unpack()[0]
        )
        if col != "/":
            return col
        cols = (
            self._host()
            .call_sync(
                BUS_NAME,
                SERVICE_PATH,
                "org.freedesktop.DBus.Properties",
                "Get",
                GLib.Variant("(ss)", ("org.freedesktop.Secret.Service", "Collections")),
                GLib.VariantType("(v)"),
                Gio.DBusCallFlags.NONE,
                5000,
                None,
            )
            .unpack()[0]
        )
        if not cols:
            raise DbusPolicyError(ERR_NO_SUCH, "No host secret collection available")
        return cols[0]

    def _verify_host_item_attrs(self, host_path: str) -> bool:
        val = (
            self._host()
            .call_sync(
                BUS_NAME,
                host_path,
                "org.freedesktop.DBus.Properties",
                "Get",
                GLib.Variant("(ss)", ("org.freedesktop.Secret.Item", "Attributes")),
                GLib.VariantType("(v)"),
                Gio.DBusCallFlags.NONE,
                5000,
                None,
            )
            .unpack()[0]
        )
        return all(val.get(k) == v for k, v in ALLOWED_ATTRS.items())

    def _resolve_allowed_item(self, use_collection: bool) -> tuple:
        if use_collection:
            col = self._host_default_collection()
            items = (
                self._host()
                .call_sync(
                    BUS_NAME,
                    col,
                    "org.freedesktop.Secret.Collection",
                    "SearchItems",
                    GLib.Variant("(a{ss})", (ALLOWED_ATTRS,)),
                    GLib.VariantType("(ao)"),
                    Gio.DBusCallFlags.NONE,
                    5000,
                    None,
                )
                .unpack()[0]
            )
            unlocked = [p for p in items if self._verify_host_item_attrs(p)]
            locked = []
        else:
            raw_u, raw_l = (
                self._host()
                .call_sync(
                    BUS_NAME,
                    SERVICE_PATH,
                    "org.freedesktop.Secret.Service",
                    "SearchItems",
                    GLib.Variant("(a{ss})", (ALLOWED_ATTRS,)),
                    GLib.VariantType("(aoao)"),
                    Gio.DBusCallFlags.NONE,
                    5000,
                    None,
                )
                .unpack()
            )
            unlocked = [p for p in raw_u if self._verify_host_item_attrs(p)]
            locked = [p for p in raw_l if self._verify_host_item_attrs(p)]
        if unlocked:
            self._host_item_path = unlocked[0]
            return ([PROXY_ITEM], [])
        if locked:
            self._host_item_path = locked[0]
            return ([], [PROXY_ITEM])
        self._host_item_path = None
        return ([], [])

    def _rewrite_secret_tuple(self, sec_var, proxy_session: str):
        return GLib.Variant.new_tuple(
            GLib.Variant.new_object_path(proxy_session),
            sec_var.get_child_value(1),
            sec_var.get_child_value(2),
            sec_var.get_child_value(3),
        )

    def _svc_read_alias(self, params):
        name = params.unpack()[0]
        target = PROXY_COLLECTION if name == "default" else "/"
        return GLib.Variant("(o)", (target,))

    def _svc_search_items(self, params):
        attrs = params.unpack()[0]
        if dict(attrs) != ALLOWED_ATTRS:
            return GLib.Variant("(aoao)", ([], []))
        unlocked, locked = self._resolve_allowed_item(use_collection=False)
        return GLib.Variant("(aoao)", (unlocked, locked))

    def _svc_open_session(self, params):
        res = self._host().call_sync(
            BUS_NAME,
            SERVICE_PATH,
            "org.freedesktop.Secret.Service",
            "OpenSession",
            params,
            GLib.VariantType("(vo)"),
            Gio.DBusCallFlags.NONE,
            5000,
            None,
        )
        host_sess = res.get_child_value(1).get_string()
        self._next_session_id += 1
        proxy_sess = f"{SESSION_PREFIX}{self._next_session_id}"
        self._sessions[proxy_sess] = host_sess
        self._session_regs[proxy_sess] = self._priv_conn.register_object(
            proxy_sess,
            self._session_iface,
            lambda *args: self._dispatch_session(args[2], args[4], args[6]),
            None,
            None,
        )
        return GLib.Variant.new_tuple(
            res.get_child_value(0),
            GLib.Variant.new_object_path(proxy_sess),
        )

    def _svc_unlock(self, params):
        objs = list(params.unpack()[0])
        requested = []
        for obj in objs:
            if obj in (PROXY_COLLECTION, PROXY_ALIAS):
                requested.append((obj, self._host_default_collection()))
            elif obj == PROXY_ITEM and self._host_item_path:
                requested.append((obj, self._host_item_path))
            else:
                raise DbusPolicyError(ERR_NO_SUCH, "Unknown object path")
        host_targets = list(dict.fromkeys(ht for _, ht in requested))
        if not host_targets:
            return GLib.Variant("(aoo)", ([], "/"))
        unlocked_host, prompt = (
            self._host()
            .call_sync(
                BUS_NAME,
                SERVICE_PATH,
                "org.freedesktop.Secret.Service",
                "Unlock",
                GLib.Variant("(ao)", (host_targets,)),
                GLib.VariantType("(aoo)"),
                Gio.DBusCallFlags.NONE,
                5000,
                None,
            )
            .unpack()
        )
        if prompt != "/":
            raise DbusPolicyError(
                ERR_FAILED, "Interactive unlock prompt disabled in sandbox"
            )
        unlocked_set = set(unlocked_host)
        mapped = [obj for obj, ht in requested if ht in unlocked_set]
        return GLib.Variant("(aoo)", (mapped, "/"))

    def _svc_get_secrets(self, params):
        items = list(params.get_child_value(0).unpack())
        proxy_sess = params.get_child_value(1).get_string()
        host_sess = self._sessions.get(proxy_sess)
        if not host_sess:
            raise DbusPolicyError(ERR_NO_SUCH, "Unknown session")
        if not items:
            return GLib.Variant("(a{o(oayays)})", ({},))
        if any(item != PROXY_ITEM for item in items) or not self._host_item_path:
            raise DbusPolicyError(ERR_NO_SUCH, "Item not exposed by sandbox policy")
        host_res = self._host().call_sync(
            BUS_NAME,
            SERVICE_PATH,
            "org.freedesktop.Secret.Service",
            "GetSecrets",
            GLib.Variant("(aoo)", ([self._host_item_path], host_sess)),
            GLib.VariantType("(a{o(oayays)})"),
            Gio.DBusCallFlags.NONE,
            5000,
            None,
        )
        dict_var = host_res.get_child_value(0)
        if dict_var.n_children() < 1:
            raise DbusPolicyError(ERR_NO_SUCH, "Item secret unavailable")
        entry = dict_var.get_child_value(0)
        if entry.get_child_value(0).get_string() != self._host_item_path:
            raise DbusPolicyError(ERR_NO_SUCH, "Unexpected secret item")
        rebuilt = self._rewrite_secret_tuple(entry.get_child_value(1), proxy_sess)
        builder = GLib.VariantBuilder(GLib.VariantType("a{o(oayays)}"))
        entry_val = GLib.Variant.new_dict_entry(
            GLib.Variant.new_object_path(PROXY_ITEM), rebuilt
        )
        builder.add_value(entry_val)
        return GLib.Variant.new_tuple(builder.end())

    def _dispatch_session(self, obj_path: str, method: str, inv) -> None:
        if method != "Close":
            inv.return_dbus_error(ERR_NOT_SUP, "Unsupported session method")
            return
        host_sess = self._sessions.pop(obj_path, None)
        reg_id = self._session_regs.pop(obj_path, None)
        if reg_id and self._priv_conn:
            self._priv_conn.unregister_object(reg_id)
        if host_sess:
            try:
                self._host().call_sync(
                    BUS_NAME,
                    host_sess,
                    "org.freedesktop.Secret.Session",
                    "Close",
                    None,
                    None,
                    Gio.DBusCallFlags.NONE,
                    3000,
                    None,
                )
            except GLib.Error as exc:
                sys.stderr.write(f"Session close warning: {exc.domain}\n")
        inv.return_value(None)

    def _dispatch_service(self, method: str, params, inv) -> None:
        handler = self._service_handlers.get(method)
        if handler is None:
            inv.return_dbus_error(
                ERR_NOT_SUP, f"Service method {method} disabled in sandbox"
            )
            return
        try:
            inv.return_value(handler(params))
        except DbusPolicyError as err:
            inv.return_dbus_error(err.code, err.message)
        except GLib.Error:
            inv.return_dbus_error(ERR_FAILED, "Host Secret Service request failed")

    def _dispatch_collection(self, method: str, params, inv) -> None:
        if method != "SearchItems":
            inv.return_dbus_error(
                ERR_NOT_SUP, f"Collection method {method} disabled in sandbox"
            )
            return
        attrs = params.unpack()[0]
        if dict(attrs) != ALLOWED_ATTRS:
            inv.return_value(GLib.Variant("(ao)", ([],)))
            return
        try:
            unlocked, locked = self._resolve_allowed_item(use_collection=True)
            inv.return_value(GLib.Variant("(ao)", (unlocked or locked,)))
        except DbusPolicyError as err:
            inv.return_dbus_error(err.code, err.message)
        except GLib.Error:
            inv.return_dbus_error(ERR_FAILED, "Host Secret Collection request failed")

    def _dispatch_item(self, method: str, params, inv) -> None:
        if method != "GetSecret":
            inv.return_dbus_error(
                ERR_NOT_SUP, f"Item method {method} disabled in sandbox"
            )
            return
        if not self._host_item_path:
            inv.return_dbus_error(ERR_NO_SUCH, "Item not resolved")
            return
        proxy_sess = params.get_child_value(0).get_string()
        host_sess = self._sessions.get(proxy_sess)
        if not host_sess:
            inv.return_dbus_error(ERR_NO_SUCH, "Unknown session")
            return
        try:
            host_sec = self._host().call_sync(
                BUS_NAME,
                self._host_item_path,
                "org.freedesktop.Secret.Item",
                "GetSecret",
                GLib.Variant("(o)", (host_sess,)),
                GLib.VariantType("((oayays))"),
                Gio.DBusCallFlags.NONE,
                5000,
                None,
            )
            rebuilt = self._rewrite_secret_tuple(
                host_sec.get_child_value(0), proxy_sess
            )
            inv.return_value(GLib.Variant.new_tuple(rebuilt))
        except GLib.Error:
            inv.return_dbus_error(ERR_FAILED, "Host Secret Item request failed")

    def _get_service_prop(self, prop_name: str):
        if prop_name == "Collections":
            return GLib.Variant("ao", [PROXY_COLLECTION])
        return None

    def _get_collection_prop(self, prop_name: str):
        prop_map = {
            "Items": GLib.Variant("ao", []),
            "Label": GLib.Variant("s", "Konoha"),
            "Locked": GLib.Variant("b", False),
            "Created": GLib.Variant("t", 0),
            "Modified": GLib.Variant("t", 0),
        }
        return prop_map.get(prop_name)

    def _get_item_prop(self, prop_name: str):
        if not self._host_item_path:
            return None
        try:
            res = self._host().call_sync(
                BUS_NAME,
                self._host_item_path,
                "org.freedesktop.DBus.Properties",
                "Get",
                GLib.Variant("(ss)", ("org.freedesktop.Secret.Item", prop_name)),
                GLib.VariantType("(v)"),
                Gio.DBusCallFlags.NONE,
                5000,
                None,
            )
            return res.get_child_value(0).get_variant()
        except GLib.Error as exc:
            sys.stderr.write(f"Item property read error: {exc.domain}\n")
            return None

    def run(self) -> None:
        flags = (
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT
            | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
        )
        self._priv_conn = Gio.DBusConnection.new_for_address_sync(
            self.private_addr, flags, None, None
        )
        self._priv_conn.register_object(
            SERVICE_PATH,
            self._service_iface,
            lambda *args: self._dispatch_service(args[4], args[5], args[6]),
            lambda *args: self._get_service_prop(args[4]),
            None,
        )
        for col_path in (PROXY_COLLECTION, PROXY_ALIAS):
            self._priv_conn.register_object(
                col_path,
                self._col_iface,
                lambda *args: self._dispatch_collection(args[4], args[5], args[6]),
                lambda *args: self._get_collection_prop(args[4]),
                None,
            )
        self._priv_conn.register_object(
            PROXY_ITEM,
            self._item_iface,
            lambda *args: self._dispatch_item(args[4], args[5], args[6]),
            lambda *args: self._get_item_prop(args[4]),
            None,
        )

        def on_acquired(_conn, _name):
            sys.stdout.write("READY\n")
            sys.stdout.flush()

        def on_lost(_conn, _name):
            self._loop.quit()

        owner_id = Gio.bus_own_name_on_connection(
            self._priv_conn, BUS_NAME, Gio.BusNameOwnerFlags.NONE, on_acquired, on_lost
        )
        GLib.unix_signal_add(
            GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: (self._loop.quit(), True)[1]
        )
        GLib.unix_signal_add(
            GLib.PRIORITY_DEFAULT, signal.SIGINT, lambda: (self._loop.quit(), True)[1]
        )
        try:
            self._loop.run()
        finally:
            Gio.bus_unown_name(owner_id)


def probe_bus(private_addr: str, timeout_ms: int) -> int:
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    last_err = ""
    flags = (
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT
        | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    )
    while time.monotonic() < deadline:
        try:
            conn = Gio.DBusConnection.new_for_address_sync(
                private_addr, flags, None, None
            )
            res = conn.call_sync(
                "org.freedesktop.DBus",
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus",
                "NameHasOwner",
                GLib.Variant("(s)", (BUS_NAME,)),
                GLib.VariantType("(b)"),
                Gio.DBusCallFlags.NONE,
                1000,
                None,
            )
            if res.unpack()[0]:
                return 0
        except GLib.Error as exc:
            last_err = exc.message
        time.sleep(0.02)
    if last_err:
        sys.stderr.write(f"Keyring probe timeout: {last_err}\n")
    return 1


def main() -> int:
    set_parent_death_signal()
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-bus", required=True)
    parser.add_argument("--host-bus", default="")
    parser.add_argument("--probe-bus", action="store_true")
    parser.add_argument("--timeout-ms", type=int, default=5000)
    args = parser.parse_args()
    if args.probe_bus:
        return probe_bus(args.private_bus, args.timeout_ms)
    if not args.host_bus:
        raise ValueError("--host-bus is required unless --probe-bus is set")
    KeyringProxy(args.private_bus, args.host_bus).run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
