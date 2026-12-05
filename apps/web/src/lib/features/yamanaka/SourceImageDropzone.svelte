<script lang="ts">
  import { toast } from '#lib/state/toast.svelte.ts';
  import {
    YAMANAKA_MAX_SOURCE_IMAGES,
    YAMANAKA_MAX_SOURCE_IMAGE_BYTES,
    normalizeSourceImageDataUrl,
    uploadYamanakaSourceImages,
    validateSourceImageFile,
    type YamanakaSourceImage
  } from './yamanakaClient.ts';

  let {
    images = $bindable<YamanakaSourceImage[]>([]),
    maxImages = YAMANAKA_MAX_SOURCE_IMAGES
  }: {
    images?: YamanakaSourceImage[];
    maxImages?: number;
  } = $props();

  let isUploading = $state(false);
  let isDragging = $state(false);
  let uploadError = $state('');
  let fileInputEl = $state<HTMLInputElement | null>(null);

  const remainingSlots = $derived(Math.max(0, maxImages - images.length));

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error(`Could not read file "${file.name}"`));
      reader.readAsDataURL(file);
    });
  }

  async function processFiles(fileList: FileList | File[] | null): Promise<void> {
    if (!fileList || fileList.length === 0 || isUploading) return;
    uploadError = '';
    const files = Array.from(fileList);

    if (remainingSlots <= 0) {
      uploadError = `Maximum ${maxImages} source images reached. Remove one before uploading more.`;
      return;
    }

    const accepted = files.slice(0, remainingSlots);
    const rejectedCount = files.length - accepted.length;
    const validated: Array<{ file: File; mimeType: string }> = [];

    for (const file of accepted) {
      const check = validateSourceImageFile(file, YAMANAKA_MAX_SOURCE_IMAGE_BYTES);
      if (!check.ok) {
        uploadError = check.error;
        toast.error(check.error);
        if (fileInputEl) fileInputEl.value = '';
        return;
      }
      validated.push({ file, mimeType: check.mimeType });
    }

    isUploading = true;
    const newlyUploaded: YamanakaSourceImage[] = [];
    try {
      for (const { file, mimeType } of validated) {
        const rawDataUrl = await readFileAsBase64(file);
        const data_base64 = normalizeSourceImageDataUrl(rawDataUrl, mimeType);
        const res = await uploadYamanakaSourceImages([{ filename: file.name, data_base64 }]);
        if (Array.isArray(res.images)) {
          newlyUploaded.push(...res.images);
        }
      }
      images = [...images, ...newlyUploaded];
      toast.success(
        `Uploaded ${newlyUploaded.length} product image${newlyUploaded.length === 1 ? '' : 's'} (${images.length}/${maxImages}).`
      );
      if (rejectedCount > 0) {
        uploadError = `Uploaded ${newlyUploaded.length} image(s); ${rejectedCount} skipped due to the ${maxImages}-image limit.`;
      }
    } catch (err) {
      if (newlyUploaded.length > 0) {
        images = [...images, ...newlyUploaded];
      }
      uploadError = err instanceof Error ? err.message : String(err);
      toast.error('Image upload failed: ' + uploadError);
    } finally {
      isUploading = false;
      if (fileInputEl) fileInputEl.value = '';
    }
  }

  function moveImage(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= images.length) return;
    const next = [...images];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    images = next;
  }

  function removeImage(id: string): void {
    images = images.filter((item) => item.id !== id);
    uploadError = '';
  }

  function clearAll(): void {
    images = [];
    uploadError = '';
  }
</script>

<div class="space-y-3" data-testid="yamanaka-source-image-uploader">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div>
      <span class="text-xs font-extrabold" style="color: var(--am-ink);">
        Source / Product Images (Optional, up to {maxImages})
      </span>
      <p class="text-[11px]" style="color: var(--am-ink-3);">
        Upload 1 to {maxImages} product photos (PNG, JPEG, WebP, max 5 MB each). Each photo becomes a dedicated 2D scene and video clip segment.
      </p>
    </div>

    <div class="flex items-center gap-2">
      <span class="am-well-pill px-2.5 py-0.5 text-[11px] font-mono font-bold" style="color: var(--am-ink-2);" data-testid="yamanaka-source-count">
        {images.length}/{maxImages}
      </span>
      {#if images.length > 0}
        <button
          type="button"
          onclick={clearAll}
          class="text-xs font-semibold underline cursor-pointer"
          style="color: var(--am-ink-3);"
        >
          Clear all
        </button>
      {/if}
    </div>
  </div>

  <div
    role="region"
    aria-label="Source image drop zone"
    ondragover={(e) => { e.preventDefault(); isDragging = true; }}
    ondragleave={() => { isDragging = false; }}
    ondrop={(e) => {
      e.preventDefault();
      isDragging = false;
      processFiles(e.dataTransfer?.files || null);
    }}
    class="rounded-[14px] border-2 border-dashed p-4 transition-colors flex flex-wrap items-center justify-between gap-3"
    style="border-color: {isDragging ? 'var(--theme-focus)' : 'var(--am-line-strong)'}; background: color-mix(in srgb, var(--am-surface) 60%, transparent);"
  >
    <div class="space-y-0.5 min-w-0">
      <p class="text-xs font-bold" style="color: var(--am-ink);">
        {isUploading ? 'Uploading source images...' : 'Drag & drop product photos here or browse files'}
      </p>
      <p class="text-[11px]" style="color: var(--am-ink-3);">
        Supports multi-select (uploaded sequentially, 1 image per request; max 5 MB per image, up to {maxImages} images).
      </p>
    </div>

    <input
      bind:this={fileInputEl}
      type="file"
      accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
      multiple
      class="sr-only"
      id="yamanaka-source-file-input"
      data-testid="yamanaka-source-file-input"
      onchange={(e) => processFiles((e.currentTarget as HTMLInputElement).files)}
    />
    <button
      type="button"
      disabled={isUploading || remainingSlots <= 0}
      onclick={() => fileInputEl?.click()}
      data-testid="yamanaka-source-upload-btn"
      class="btn-3d min-h-[40px] px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
    >
      {isUploading ? 'Uploading...' : 'Upload Product Images'}
    </button>
  </div>

  {#if uploadError}
    <div role="alert" class="p-2.5 rounded-[10px] border badge-status badge-status-danger text-xs font-semibold">
      {uploadError}
    </div>
  {/if}

  {#if images.length > 0}
    <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2.5" data-testid="yamanaka-source-thumbnails">
      {#each images as img, idx (img.id)}
        <div class="am-well p-2 rounded-[12px] space-y-1.5 min-w-0">
          <div class="relative aspect-square w-full rounded-[8px] overflow-hidden bg-slate-900/40 border" style="border-color: var(--am-line-strong);">
            <img
              src={img.url}
              alt={img.label}
              class="w-full h-full object-cover"
              loading="lazy"
            />
            <span class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-mono font-bold">
              #{idx + 1}
            </span>
          </div>
          <p class="text-[11px] font-semibold truncate" style="color: var(--am-ink);" title={img.label}>
            {img.label}
          </p>
          <div class="flex items-center justify-between gap-1">
            <div class="flex items-center gap-1">
              <button
                type="button"
                disabled={idx === 0}
                onclick={() => moveImage(idx, -1)}
                aria-label="Move {img.label} left"
                class="px-1.5 py-0.5 rounded text-[10px] font-bold border cursor-pointer disabled:opacity-35"
                style="border-color: var(--am-line-strong); color: var(--am-ink-2);"
              >
                &lt;
              </button>
              <button
                type="button"
                disabled={idx === images.length - 1}
                onclick={() => moveImage(idx, 1)}
                aria-label="Move {img.label} right"
                class="px-1.5 py-0.5 rounded text-[10px] font-bold border cursor-pointer disabled:opacity-35"
                style="border-color: var(--am-line-strong); color: var(--am-ink-2);"
              >
                &gt;
              </button>
            </div>
            <button
              type="button"
              onclick={() => removeImage(img.id)}
              aria-label="Remove {img.label}"
              class="px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer text-status-danger"
            >
              Remove
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>
