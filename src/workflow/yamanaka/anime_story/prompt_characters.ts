/**
 * Character extraction, preset classification, and contextual storyboard copy
 * helpers for Yamanaka story compilation. Eliminates generic placeholder
 * actor IDs and stock dialogue lines across non-ninja human prompts.
 */

import type {
  AnimeSceneType,
  StoryCharacterSpec,
  StoryDialogueCue,
  StoryMotionCue,
  SpeciesKind,
  AnimeStorySpec,
} from './story_schema';

export const SPRITE_EXPLICIT_RE = /\b(ninja|shinobi|konoha|naruto|sasuke|kakashi|hokage|kage|jonin|anbu|akatsuki|chunin|genin|sannin|sharingan|kunai|shuriken)\b/i;
export const ANIMAL_SUBJECT_RE = /\b(ducks?|ducklings?|birds?|owls?|swans?|geese|goose|penguins?|cats?|kittens?|dogs?|pupp(?:y|ies)|fox(?:es)?|rabbits?|bunn(?:y|ies)|bears?|cubs?|deer|fawns?|wolves|wolf|dragons?|frogs?|turtles?|horses?|pon(?:y|ies)|lions?|tigers?|elephants?|pandas?|monkeys?|bebek|kucing|anjing|kelinci|rubah|beruang|burung|rusa)\b/i;
export const HUMAN_CHARACTER_RE = /\b(kakak|adik|beradik|abang|sahabat|keluarga|orang\s+tua|ayah|ibu|mahasiswa|murid|guru|wisudawan|anak|remaja|pemuda|siblings?|brother|sister|boy|girl|man|woman|parent|parents|mother|father|student|students|teacher|narrator|hero|heroine|warrior|knight|fighter|samurai|ninja|shinobi|character|characters|protagonist|person|people|friends?|couple|duo|mentor|scholar|anime|portrait)\b/i;
export const CREATURE_CHARACTER_RE = /\b(ducks?|ducklings?|birds?|owls?|swans?|geese|goose|penguins?|cats?|kittens?|dogs?|pupp(?:y|ies)|fox(?:es)?|rabbits?|bunn(?:y|ies)|bears?|cubs?|deer|fawns?|wolves|wolf|dragons?|frogs?|turtles?|horses?|pon(?:y|ies)|lions?|tigers?|elephants?|pandas?|monkeys?|bebek|kucing|anjing|kelinci|rubah|beruang|burung|rusa|robot|mascot)\b/i;
const EXPLICIT_HUMAN_NOUN_RE = /\b(kakak|adik|beradik|abang|mahasiswa|murid|guru|wisudawan|anak|remaja|pemuda|boy|girl|man|woman|student|students|teacher|warrior|knight|samurai|ninja|shinobi|princess|prince|king|queen|person|people|human)\b/i;
const INDONESIAN_PROMPT_RE = /\b(kakak|adik|beradik|abang|sahabat|keluarga|orang\s+tua|ayah|ibu|mahasiswa|murid|guru|anak|remaja|pemuda|dan|di|ke|dari|dengan|untuk|pada|jalan|desa|rumah|sekolah|kampus|hutan|gunung|senja|pagi|malam|masjid|adab|bebek|sungai|sore)\b/i;

export interface PromptAnimalInfo {
  readonly isAnimal: boolean;
  readonly isAvian: boolean;
  readonly isDuck: boolean;
  readonly primaryAnimal: string | null;
}

/** Detect non-human animal subjects cleanly even when kinship words ("mother") appear. */
export function detectPromptAnimalSubject(prompt: string): PromptAnimalInfo {
  const text = String(prompt || '');
  const animalMatch = text.match(ANIMAL_SUBJECT_RE);
  if (!animalMatch) {
    return { isAnimal: false, isAvian: false, isDuck: false, primaryAnimal: null };
  }
  const hasExplicitHuman = EXPLICIT_HUMAN_NOUN_RE.test(text);
  const rawToken = animalMatch[0].toLowerCase();
  const isDuck = /\b(ducks?|ducklings?|bebek)\b/i.test(text);
  const isAvian = isDuck || /\b(birds?|owls?|swans?|geese|goose|penguins?|burung)\b/i.test(text);
  return {
    isAnimal: !hasExplicitHuman,
    isAvian,
    isDuck,
    primaryAnimal: rawToken.replace(/(?:s|es)$/i, '')
  };
}

function sanitizeQueryText(raw: string): string {
  return raw
    .replace(/\b2d\b/gi, '')
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyRole(raw: string, defaultLabel: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return slug.length > 0 ? slug : defaultLabel;
}

function titleWord(raw: string): string {
  const clean = raw.trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase() : 'Character';
}

/** Return true when prompt/preset depicts human or anime characters rather than bare objects. */
export function isCharacterSubjectPrompt(prompt: string, preset?: string | null): boolean {
  const cleanPreset = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const text = String(prompt || '');
  if (cleanPreset === 'character') return true;
  if (HUMAN_CHARACTER_RE.test(text) || CREATURE_CHARACTER_RE.test(text)) return true;
  return /\b(vs\.?|versus|against)\b/i.test(text);
}

/** Choose a subject-matched preset when the caller omitted an explicit preset ID. */
export function resolveEffectivePreset(prompt: string, explicitPreset?: string | null): string {
  const raw = typeof explicitPreset === 'string'
    ? explicitPreset.trim().toLowerCase().replace(/[\s-]+/g, '_')
    : '';
  if (raw && !/^(?:auto|prompt|prompt_driven|default|none)$/.test(raw)) return raw;
  const text = String(prompt || '');
  if (isCharacterSubjectPrompt(text)) return 'character';
  if (/\b(room|bedroom|living\s*room|kitchen|cafe|library|office|classroom|interior|bookshelf|windows?|casement|skylight|balcony)\b/i.test(text)) {
    return 'room';
  }
  if (/\b(logo|emblem|badge|monogram|crest|brand\s*mark|icon)\b/i.test(text)) {
    return 'logo_3d';
  }
  if (/\b(pen|pencil|mug|cup|bottle|flask|vase|watch|phone|laptop|headphone|camera|speaker|shoe|bag|ring|product)\b/i.test(text)) {
    return 'product_shot';
  }
  return 'cinematic';
}

/** Pick art style matching prompt subject, mood, and preset across all creative genres. */
export function resolveArtStyle(prompt: string, preset: string, sceneType: AnimeSceneType): string {
  const lower = String(prompt || '').toLowerCase();
  if (preset === 'product_shot' || preset === 'logo_3d') return 'studio-product';
  if (SPRITE_EXPLICIT_RE.test(lower) && (sceneType === 'combat' || sceneType === 'action')) return 'shonen-action';
  if (detectPromptAnimalSubject(prompt).isAnimal) return 'storybook-cel';
  if (/\b(space|cosmic|galaxy|sci-?fi|cyber|futuristic|nebula|orbit)\b/.test(lower)) return 'scifi-cinematic';
  if (/\b(watercolor|pastel|painting|fable|storybook|gentle|nature)\b/.test(lower)) return 'storybook-cel';
  if (/\b(fantasy|dragon|magic|enchanted|mystical)\b/.test(lower)) return 'painterly-fantasy';
  if (sceneType === 'combat' || sceneType === 'action') return 'dynamic-action';
  if (isCharacterSubjectPrompt(prompt, preset)) return 'anime-cel';
  return preset === 'room' ? 'anime-interior' : 'universal-illustration';
}

export function inferSpecies(name: string, sceneType: AnimeSceneType, prompt = ''): SpeciesKind {
  const target = `${name}`.toLowerCase();
  if (/duckling|anak\s*bebek/i.test(target)) return 'duckling';
  if (/duck|bebek/i.test(target)) return 'mother_duck';
  const animalInfo = detectPromptAnimalSubject(target);
  if (animalInfo.primaryAnimal) return animalInfo.primaryAnimal;
  if (SPRITE_EXPLICIT_RE.test(name)) return 'shinobi';
  if (/\b(scholar|sensei|teacher|student|librarian)\b/i.test(name)) return 'scholar';
  const promptAnimal = detectPromptAnimalSubject(prompt);
  if (promptAnimal.isAnimal) {
    if (promptAnimal.isDuck) return /\b(mother|mom|ibu|induk|parent)\b/i.test(name) ? 'mother_duck' : 'duckling';
    return promptAnimal.primaryAnimal || 'creature';
  }
  if (SPRITE_EXPLICIT_RE.test(prompt) && (sceneType === 'combat' || sceneType === 'action')) return 'shinobi';
  if (HUMAN_CHARACTER_RE.test(name) || HUMAN_CHARACTER_RE.test(prompt)) return 'human_apprentice';
  if (sceneType === 'study') return 'scholar';
  return 'civilian';
}

function makeCharacter(
  id: string,
  name: string,
  species: SpeciesKind,
  opts: Partial<Omit<StoryCharacterSpec, 'id' | 'name' | 'species' | 'sourceType'>> = {}
): StoryCharacterSpec {
  return {
    id,
    name,
    species,
    sourceType: 'procedural_svg',
    pitchShift: opts.pitchShift ?? 1.0,
    ...(opts.role ? { role: opts.role } : {}),
    ...(opts.hairColor ? { hairColor: opts.hairColor } : {}),
    ...(opts.outfitColor ? { outfitColor: opts.outfitColor } : {}),
    ...(opts.accentColor ? { accentColor: opts.accentColor } : {}),
    ...(opts.heightScale !== undefined ? { heightScale: opts.heightScale } : {}),
    ...(opts.pose ? { pose: opts.pose } : {}),
  };
}

function extractAnimalCharacters(prompt: string): StoryCharacterSpec[] | null {
  const animalInfo = detectPromptAnimalSubject(prompt);
  if (!animalInfo.isAnimal || !animalInfo.primaryAnimal) return null;
  const isId = INDONESIAN_PROMPT_RE.test(prompt);
  const hasMother = /\b(mother|mom|mama|parent|ibu|induk)\b/i.test(prompt);
  const hasFather = /\b(father|dad|papa|ayah)\b/i.test(prompt);
  if (animalInfo.isDuck) {
    if (hasMother || hasFather) {
      const parentName = hasFather
        ? (isId ? 'Ayah Bebek' : 'Father Duck')
        : (isId ? 'Ibu Bebek' : 'Mother Duck');
      return [
        makeCharacter('duckling', isId ? 'Anak Bebek' : 'Duck', 'duckling', {
          role: 'protagonist', pitchShift: 1.08, outfitColor: '#fbbf24', accentColor: '#ea580c', heightScale: 0.72, pose: 'walk',
        }),
        makeCharacter('mother_duck', parentName, 'mother_duck', {
          role: 'parent', pitchShift: 0.94, outfitColor: '#f8fafc', accentColor: '#ea580c', heightScale: 1.0, pose: 'walk',
        }),
      ];
    }
    return [
      makeCharacter('duckling', isId ? 'Bebek Kecil' : 'Duck', 'duckling', {
        role: 'protagonist', pitchShift: 1.06, outfitColor: '#fbbf24', accentColor: '#ea580c', heightScale: 0.86, pose: 'walk',
      }),
      makeCharacter('flock_mate', isId ? 'Teman Bebek' : 'River Duck', 'mother_duck', {
        role: 'companion', pitchShift: 0.98, outfitColor: '#f8fafc', accentColor: '#fb923c', heightScale: 0.96, pose: 'walk',
      }),
    ];
  }
  const animalTitle = titleWord(animalInfo.primaryAnimal);
  const sp = animalInfo.primaryAnimal as SpeciesKind;
  if (hasMother || hasFather) {
    const parentPrefix = hasFather ? 'Father' : 'Mother';
    return [
      makeCharacter(`young_${animalInfo.primaryAnimal}`, `Young ${animalTitle}`, sp, {
        role: 'protagonist', pitchShift: 1.06, outfitColor: '#d97706', accentColor: '#fde68a', heightScale: 0.74, pose: 'walk',
      }),
      makeCharacter(`mother_${animalInfo.primaryAnimal}`, `${parentPrefix} ${animalTitle}`, sp, {
        role: 'parent', pitchShift: 0.94, outfitColor: '#78350f', accentColor: '#fbbf24', heightScale: 1.0, pose: 'walk',
      }),
    ];
  }
  return [
    makeCharacter(slugifyRole(animalTitle, 'animal_lead'), animalTitle, sp, {
      role: 'protagonist', pitchShift: 1.0, outfitColor: '#d97706', accentColor: '#fde68a', heightScale: 1.0, pose: 'walk',
    }),
  ];
}

/** Extract prompt-accurate characters with roles, palette hues, scale proportions, and poses. */
export function extractCharacters(prompt: string, sceneType: AnimeSceneType): StoryCharacterSpec[] {
  const animalCast = extractAnimalCharacters(prompt);
  if (animalCast) return animalCast;

  const hasFamilyRole = /\b(orang\s+tua|ayah|ibu|parent|parents|mother|father)\b/i.test(prompt)
    && /\b(anak|child|children|remaja|pemuda|mahasiswa|student|keluarga|family)\b/i.test(prompt);
  if (hasFamilyRole) {
    const isId = INDONESIAN_PROMPT_RE.test(prompt);
    return [
      makeCharacter(isId ? 'anak' : 'child', isId ? 'Anak' : 'Child', 'human_apprentice', {
        role: isId ? 'child' : 'protagonist',
        pitchShift: 1.04,
        hairColor: '#1f2937',
        outfitColor: '#2563eb',
        accentColor: '#38bdf8',
        heightScale: 0.92,
        pose: 'walk',
      }),
      makeCharacter(isId ? 'orang_tua' : 'parent', isId ? 'Orang Tua' : 'Parent', 'civilian', {
        role: 'elder',
        pitchShift: 0.94,
        hairColor: '#475569',
        outfitColor: '#d97706',
        accentColor: '#fde68a',
        heightScale: 1.0,
        pose: 'wave',
      }),
    ];
  }

  const vsMatch = prompt.match(/([A-Za-z][A-Za-z0-9' -]{1,28}?)\s+(?:vs\.?|versus|against)\s+([A-Za-z][A-Za-z0-9' -]{1,28}?)(?:\s+(?:in|at|on|under|during|with|for)\b|[.,!?;]|$)/i);
  if (vsMatch) {
    const cleanA = sanitizeQueryText(vsMatch[1]).replace(/^(?:an?|the)\s+/i, '').trim() || 'Lead Fighter';
    const cleanB = sanitizeQueryText(vsMatch[2]).replace(/^(?:an?|the)\s+/i, '').trim() || 'Rival';
    const idA = slugifyRole(cleanA, 'lead');
    let idB = slugifyRole(cleanB, 'rival');
    if (idB === idA) idB = `${idB}_rival`;
    const isCombat = sceneType === 'combat' || sceneType === 'action';
    return [
      makeCharacter(idA, cleanA, inferSpecies(cleanA, sceneType, prompt), {
        role: 'protagonist', pitchShift: 0.96, hairColor: '#1f2937', outfitColor: '#ea580c', accentColor: '#38bdf8', heightScale: 1.0, pose: isCombat ? 'combat' : 'stand',
      }),
      makeCharacter(idB, cleanB, inferSpecies(cleanB, sceneType, prompt), {
        role: 'rival', pitchShift: 1.08, hairColor: '#1e1b4b', outfitColor: '#334155', accentColor: '#f59e0b', heightScale: 0.98, pose: isCombat ? 'combat' : 'stand',
      }),
    ];
  }

  if (/\b(kakak|adik|beradik|abang)\b/i.test(prompt)) {
    return [
      makeCharacter('kakak', 'Kakak', 'human_apprentice', {
        role: 'older_sibling', pitchShift: 0.96, hairColor: '#1f2937', outfitColor: '#ea580c', accentColor: '#38bdf8', heightScale: 1.0, pose: 'walk',
      }),
      makeCharacter('adik', 'Adik', 'human_apprentice', {
        role: 'younger_sibling', pitchShift: 1.08, hairColor: '#334155', outfitColor: '#2563eb', accentColor: '#f59e0b', heightScale: 0.84, pose: 'wave',
      }),
    ];
  }

  if (/\b(siblings?|brother\s+and\s+sister|brothers|sisters)\b/i.test(prompt)) {
    return [
      makeCharacter('older_sibling', 'Older Sibling', 'human_apprentice', {
        role: 'older_sibling', pitchShift: 0.96, hairColor: '#1f2937', outfitColor: '#ea580c', accentColor: '#38bdf8', heightScale: 1.0, pose: 'walk',
      }),
      makeCharacter('younger_sibling', 'Younger Sibling', 'human_apprentice', {
        role: 'younger_sibling', pitchShift: 1.08, hairColor: '#334155', outfitColor: '#2563eb', accentColor: '#f59e0b', heightScale: 0.84, pose: 'wave',
      }),
    ];
  }

  const duoMatch = prompt.match(/\b(boy|girl|man|woman|knight|wizard|warrior|hero|student|scholar|cat|fox|robot)\s+(?:and|&|with|dan)\s+(boy|girl|man|woman|knight|wizard|warrior|hero|student|scholar|cat|fox|robot)\b/i);
  if (duoMatch) {
    const first = titleWord(duoMatch[1]);
    const second = titleWord(duoMatch[2]);
    const idA = slugifyRole(first, 'lead_actor');
    let idB = slugifyRole(second, 'partner_actor');
    if (idB === idA) idB = `${idB}_partner`;
    return [
      makeCharacter(idA, first, inferSpecies(first, sceneType, prompt), {
        role: 'protagonist', pitchShift: 0.98, hairColor: '#1f2937', outfitColor: '#2563eb', accentColor: '#f59e0b', heightScale: 1.0, pose: 'walk',
      }),
      makeCharacter(idB, second, inferSpecies(second, sceneType, prompt), {
        role: 'companion', pitchShift: 1.06, hairColor: '#7c2d12', outfitColor: '#e11d48', accentColor: '#fde68a', heightScale: 0.94, pose: 'stand',
      }),
    ];
  }

  if (SPRITE_EXPLICIT_RE.test(prompt)) {
    return [
      makeCharacter('shinobi_lead', 'Shinobi Lead', 'shinobi', {
        role: 'protagonist', pitchShift: 0.96, hairColor: '#f59e0b', outfitColor: '#ea580c', accentColor: '#1d4ed8', heightScale: 1.0, pose: sceneType === 'combat' ? 'combat' : 'stand',
      }),
      makeCharacter('rival_shinobi', 'Rival Shinobi', 'shinobi', {
        role: 'rival', pitchShift: 1.08, hairColor: '#0f172a', outfitColor: '#1e293b', accentColor: '#ef4444', heightScale: 1.0, pose: sceneType === 'combat' ? 'combat' : 'stand',
      }),
    ];
  }

  const singleHero = prompt.match(/\b(warrior|knight|samurai|hero|heroine|fighter|wizard|boy|girl|mentor)\b/i);
  if (singleHero) {
    const heroName = titleWord(singleHero[1]);
    const isAction = sceneType === 'combat' || sceneType === 'action';
    return [
      makeCharacter(slugifyRole(heroName, 'hero'), heroName, inferSpecies(heroName, sceneType, prompt), {
        role: 'protagonist', pitchShift: 0.96, hairColor: '#1f2937', outfitColor: '#dc2626', accentColor: '#f59e0b', heightScale: 1.0, pose: isAction ? 'combat' : 'stand',
      }),
      makeCharacter(isAction ? 'challenger' : 'ally', isAction ? 'Challenger' : 'Ally', 'human_apprentice', {
        role: isAction ? 'rival' : 'companion', pitchShift: 1.06, hairColor: '#312e81', outfitColor: '#334155', accentColor: '#38bdf8', heightScale: 0.96, pose: isAction ? 'combat' : 'stand',
      }),
    ];
  }

  if (/\b(student|students|mahasiswa|murid)\b/i.test(prompt) && /\b(teacher|guru|sensei|lecturer|dosen|mentor)\b/i.test(prompt)) {
    const isId = INDONESIAN_PROMPT_RE.test(prompt);
    return [
      makeCharacter(isId ? 'mahasiswa' : 'student', isId ? 'Mahasiswa' : 'Student', 'scholar', {
        role: 'student', pitchShift: 1.02, hairColor: '#1f2937', outfitColor: '#2563eb', accentColor: '#38bdf8', heightScale: 0.96, pose: 'walk',
      }),
      makeCharacter(isId ? 'guru' : 'mentor', isId ? 'Guru' : 'Mentor', 'scholar', {
        role: 'mentor', pitchShift: 0.95, hairColor: '#334155', outfitColor: '#0d9488', accentColor: '#fde68a', heightScale: 1.0, pose: 'stand',
      }),
    ];
  }

  return [
    makeCharacter('lead_character', INDONESIAN_PROMPT_RE.test(prompt) ? 'Tokoh Utama' : 'Lead', inferSpecies(prompt, sceneType, prompt), {
      role: 'protagonist', pitchShift: 0.98, hairColor: '#1f2937', outfitColor: '#2563eb', accentColor: '#f59e0b', heightScale: 1.0, pose: 'stand',
    }),
    makeCharacter('companion', INDONESIAN_PROMPT_RE.test(prompt) ? 'Pendamping' : 'Partner', inferSpecies(prompt, sceneType, prompt), {
      role: 'companion', pitchShift: 1.05, hairColor: '#475569', outfitColor: '#0d9488', accentColor: '#fde68a', heightScale: 0.94, pose: 'wave',
    }),
  ];
}

/** Pick per-shot character pose dynamically from each storyboard beat instead of static combat. */
export function selectShotCharacterPose(
  shotText: string,
  sceneType: AnimeSceneType,
  shotIndex: number
): string {
  const text = String(shotText || '').toLowerCase();
  if (sceneType === 'combat' || sceneType === 'action') {
    if (/\b(dash|sprint|charge|rush)\b/.test(text)) return 'dash';
    if (/\b(leap|jump|soar)\b/.test(text)) return 'jump';
    return shotIndex % 2 === 1 ? 'combat' : 'dash';
  }
  if (/\b(berjalan|berdampingan|walking|walk|stride|path|jalan|langkah|menuju)\b/.test(text)) return 'walk';
  if (/\b(tersenyum|kasih|hormat|smile|warm|greet|wave|caring|hand|tangan)\b/.test(text)) return 'wave';
  if (/\b(ponsel|phone|membantu|pekerjaan|study|read|montage|montase|laptop|desk|book)\b/.test(text)) return 'work';
  if (/\b(hening|sedih|kesepian|lonely|sad|silent|title\s*card|closing|fade)\b/.test(text)) return 'idle';
  const fallbackPoses = ['stand', 'wave', 'walk', 'stand'];
  return fallbackPoses[shotIndex % fallbackPoses.length];
}

const CAMERA_ANGLES: readonly string[] = [
  'wide anime establishing shot',
  'medium two-shot eye level',
  'dramatic three-quarter close-up',
  'low-angle horizon rim shot',
  'over-the-shoulder reverse shot',
  'scenic anime pull-back finale',
];

/** Build prompt-anchored shot descriptions, angles, and beats when LLM scenes have not run yet. */
export function buildContextualShotMeta(
  shotIndex: number,
  shotName: string,
  characters: readonly StoryCharacterSpec[],
  cleanPrompt: string,
  sceneType: AnimeSceneType
): { description: string; cameraAngle: string; actionBeat: string } {
  const lead = characters[0]?.name || 'Lead';
  const partner = characters[1]?.name || 'Partner';
  const topic = cleanPrompt.slice(0, 70) || 'the scene';
  const isAction = sceneType === 'combat' || sceneType === 'action';
  const label = shotName.replace(/_/g, ' ');
  const angles = CAMERA_ANGLES;
  const cameraAngle = angles[shotIndex % angles.length];

  const beats = isAction
    ? [
        `${lead} plants a firm stance while scanning ${topic}`,
        `${partner} closes the distance as dust and wind kick up`,
        `${lead} and ${partner} trade fast kinetic motion across frame`,
        `Final triumphant anime silhouette pose against golden rim light`,
      ]
    : [
        `${lead} and ${partner} explore the setting of ${topic}`,
        `${lead} guides the way along ${topic} while ${partner} stays close`,
        `${partner} reacts playfully as warm light shimmers over ${topic}`,
        `${lead} and ${partner} continue peacefully together through ${topic}`,
      ];
  const actionBeat = beats[shotIndex % beats.length];
  return {
    description: `${titleWord(label)} (${cameraAngle}): ${actionBeat}.`,
    cameraAngle,
    actionBeat,
  };
}

/** Generate prompt-derived speaker dialogue (never hardcoded filler like "Take a moment before we begin."). */
export function buildContextualDialogueLine(
  shotIndex: number,
  actor: StoryCharacterSpec,
  characters: readonly StoryCharacterSpec[],
  cleanPrompt: string,
  sceneType: AnimeSceneType
): string {
  const partner = characters.find((c) => c.id !== actor.id) || actor;
  const topic = cleanPrompt.slice(0, 56) || 'perjalanan ini';
  if (INDONESIAN_PROMPT_RE.test(cleanPrompt)) {
    const idLines = [
      `Ayo jalan berdampingan, ${partner.name}, langitnya cerah sekali hari ini.`,
      `${actor.name}, lihat ke depan—angin sore menyapa jalan kita!`,
      `Jangan terburu-buru, ${partner.name}, aku selalu menjaga langkahmu.`,
      `Hari yang indah untuk melangkah bersama di ${topic}.`,
    ];
    return idLines[shotIndex % idLines.length];
  }
  if (sceneType === 'combat' || sceneType === 'action') {
    const actionLines = [
      `Watch the opening, ${partner.name}—we move together on three!`,
      `Keep your balance steady as the wind picks up!`,
      `Right beside you, ${partner.name}—push through!`,
      `The horizon clears after the final clash.`,
    ];
    return actionLines[shotIndex % actionLines.length];
  }
  const storyLines = [
    `Look at how the light opens across ${topic}, ${partner.name}.`,
    `Walk alongside me—there is so much ahead for us to see.`,
    `Ready when you are, ${partner.name}; keep pace with me!`,
    `Side by side, every step through ${topic} feels brighter.`,
  ];
  return storyLines[shotIndex % storyLines.length];
}

export interface LlmStoryboardSceneInput {
  shotId?: string;
  name?: string;
  caption?: string;
  description?: string;
  cameraAngle?: string;
  actionBeat?: string;
  speaker?: string;
  speakerName?: string;
  dialogue?: string;
  svg: string;
  layers?: Record<string, string>;
}

export interface LlmStoryboardCharacterInput {
  id: string;
  name: string;
  role?: string;
  species?: string;
  hairColor?: string;
  outfitColor?: string;
  accentColor?: string;
  heightScale?: number;
  pose?: string;
}

export interface LlmStoryboardBundleInput {
  mode: 'llm_svg';
  modelUsed: string;
  title?: string;
  artStyle?: string;
  characters?: readonly LlmStoryboardCharacterInput[];
  scenes: readonly LlmStoryboardSceneInput[];
}

function isLockedGroundedCast(spec: AnimeStorySpec, existingChars: readonly StoryCharacterSpec[]): boolean {
  if (existingChars.length === 0) return false;
  if (detectPromptAnimalSubject(spec.prompt || '').isAnimal) return true;
  return existingChars.some((c) => c.species === 'duckling' || c.species === 'mother_duck' || c.role === 'older_sibling' || c.role === 'parent' || c.role === 'elder');
}

function preservePromptCastOnLlmChar(
  ch: LlmStoryboardCharacterInput,
  base: StoryCharacterSpec | undefined,
  idx: number,
  spec: AnimeStorySpec,
  lockedCast: boolean
): StoryCharacterSpec {
  const promptLower = String(spec.prompt || '').toLowerCase();
  const rawName = String(ch.name || '').trim();
  const rawSpecies = String(ch.species || '').trim();
  const nameInPrompt = rawName ? promptLower.includes(rawName.toLowerCase()) : false;
  const keepGroundedIdentity = lockedCast && base && (!rawName || (!nameInPrompt && !/\b(?:duck|duckling|mother|father|parent|child|kakak|adik|fox|cat|dog|bear|bird)\b/i.test(rawName)));
  const effectiveName = keepGroundedIdentity ? base.name : (rawName || base?.name || `Character ${idx + 1}`);
  const effectiveId = keepGroundedIdentity ? base.id : String(ch.id || base?.id || `char_${idx + 1}`);
  const isAnimalSpec = base && (base.species === 'duckling' || base.species === 'mother_duck' || detectPromptAnimalSubject(spec.prompt || '').isAnimal);
  const badHumanOverride = isAnimalSpec && /^(?:human|human_apprentice|civilian|shinobi|scholar|person)$/i.test(rawSpecies);
  const effectiveSpecies = (badHumanOverride || keepGroundedIdentity ? base?.species : (rawSpecies as SpeciesKind) || base?.species || 'civilian') as SpeciesKind;

  return {
    ...base,
    id: effectiveId,
    name: effectiveName,
    species: effectiveSpecies,
    sourceType: 'procedural_svg',
    ...(ch.role && !keepGroundedIdentity ? { role: ch.role } : {}),
    ...(!isAnimalSpec && ch.hairColor ? { hairColor: ch.hairColor } : {}),
    ...(ch.outfitColor ? { outfitColor: ch.outfitColor } : {}),
    ...(ch.accentColor ? { accentColor: ch.accentColor } : {}),
    ...(ch.heightScale !== undefined ? { heightScale: ch.heightScale } : {}),
    ...(ch.pose ? { pose: ch.pose } : {}),
  };
}

/** Merge LLM-generated storyboard characters, shot descriptions, and dialogue into AnimeStorySpec. */
export function applyLlmStoryboardToSpec(
  spec: AnimeStorySpec,
  artwork: LlmStoryboardBundleInput,
  explicitTitle?: string
): AnimeStorySpec & { llmArtwork: LlmStoryboardBundleInput } {
  const existingChars = Array.isArray(spec.characters) ? spec.characters : [];
  const lockedCast = isLockedGroundedCast(spec, existingChars);
  const llmChars: StoryCharacterSpec[] = Array.isArray(artwork.characters) && artwork.characters.length > 0
    ? artwork.characters.map((ch, idx) => preservePromptCastOnLlmChar(ch, existingChars[idx] || existingChars[0], idx, spec, lockedCast))
    : [...existingChars];

  const charById = new Map(llmChars.map((c) => [c.id, c]));
  const charByName = new Map(llmChars.map((c) => [String(c.name || '').toLowerCase(), c]));
  const scenes = artwork.scenes || [];
  const nextShots = (spec.shots || []).map((shot, idx) => {
    const sc = scenes[idx];
    if (!sc) return shot;
    return {
      ...shot,
      ...(typeof sc.name === 'string' && sc.name.trim() ? { name: sc.name.trim().slice(0, 80) } : {}),
      ...(typeof sc.description === 'string' && sc.description.trim() ? { description: sc.description.trim() } : {}),
      ...(typeof sc.cameraAngle === 'string' && sc.cameraAngle.trim() ? { cameraAngle: sc.cameraAngle.trim() } : {}),
      ...(typeof sc.actionBeat === 'string' && sc.actionBeat.trim() ? { actionBeat: sc.actionBeat.trim() } : {}),
    };
  });

  const existingCues = Array.isArray(spec.cues) ? spec.cues : [];
  const fps = spec.fps > 0 ? spec.fps : 24;
  const nextCues: StoryDialogueCue[] = [];
  for (let idx = 0; idx < nextShots.length; idx += 1) {
    const shot = nextShots[idx];
    const sc = scenes[idx];
    const prevCue = existingCues[idx];
    const startSec = Number((shot.a / fps).toFixed(2));
    const endSec = Number((shot.b / fps).toFixed(2));
    const span = endSec - startSec;
    if (span < 0.25) continue;
    const cueStart = Number((startSec + Math.min(0.18, span * 0.06)).toFixed(2));
    const cueEnd = Number(Math.min(endSec - 0.04, cueStart + Math.min(3.8, span * 0.88)).toFixed(2));
    if (cueEnd <= cueStart) continue;

    const rawSpeaker = typeof sc?.speaker === 'string' ? sc.speaker.trim() : '';
    const rawSpeakerName = typeof sc?.speakerName === 'string' ? sc.speakerName.trim() : '';
    const matchedChar = charById.get(rawSpeaker)
      || charByName.get(rawSpeaker.toLowerCase())
      || charByName.get(rawSpeakerName.toLowerCase())
      || llmChars[idx % Math.max(1, llmChars.length)];
    const speakerId = matchedChar?.id || llmChars[0]?.id || 'protagonist';
    const allowRawName = rawSpeakerName && (!lockedCast || String(spec.prompt || '').toLowerCase().includes(rawSpeakerName.toLowerCase()));
    const speakerName = allowRawName ? rawSpeakerName : (matchedChar?.name || speakerId);
    const rawDialogue = typeof sc?.dialogue === 'string' && sc.dialogue.trim()
      ? sc.dialogue.trim()
      : (typeof sc?.caption === 'string' && sc.caption.trim()
          ? sc.caption.trim()
          : (prevCue?.text || `${speakerName} steps into the scene.`));
    nextCues.push({
      id: `c${idx + 1}_${speakerId}`,
      speaker: speakerId,
      speakerName,
      start: cueStart,
      end: cueEnd,
      text: rawDialogue,
      subtitle: rawDialogue,
    });
  }

  const nextMotionCues: StoryMotionCue[] = nextShots.map((shot, idx) => {
    const actor = llmChars[idx % Math.max(1, llmChars.length)];
    const startSec = Number((shot.a / fps).toFixed(2));
    const endSec = Number((shot.b / fps).toFixed(2));
    return {
      id: `m${idx + 1}_${actor?.id || 'lead'}`,
      actor: actor?.id || 'lead',
      motion: String(shot.pose || actor?.pose || 'walk'),
      start: startSec,
      end: endSec,
    };
  });

  const nextStage = spec.threlteStage
    ? { ...spec.threlteStage, ...(artwork.artStyle ? { artStyle: artwork.artStyle } : {}) }
    : undefined;
  return {
    ...spec,
    title: explicitTitle?.trim() || artwork.title || spec.title,
    ...(artwork.artStyle ? { artStyle: artwork.artStyle } : {}),
    ...(nextShots[0]?.description ? { shotDescription: String(nextShots[0].description) } : {}),
    ...(nextStage ? { threlteStage: nextStage } : {}),
    characters: llmChars,
    shots: nextShots,
    cues: nextCues.length > 0 ? nextCues : existingCues,
    motionCues: nextMotionCues.length > 0 ? nextMotionCues : (spec.motionCues || []),
    llmArtwork: artwork,
  };
}
