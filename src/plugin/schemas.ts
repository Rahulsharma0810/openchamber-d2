// Task E: JSON Schemas for the d2_* tools and a small dependency-free validator.
// DESIGN.md §4.5: input is plain JSON Schema (CONFIRMED style); the rules shared by all tools
// (unknown fields rejected, target.path at most 512 chars) are encoded here.

import { HIGHLIGHT_STYLES, STATUS_TAGS } from '@shared/constants';

const FILE_SCHEMA = { type: 'string', minLength: 1, maxLength: 1024 } as const;

const TARGET_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 512 },
    kind: { enum: ['node', 'container', 'edge'] },
  },
  required: ['path'],
  additionalProperties: false,
} as const;

const ANNOTATION_ID_SCHEMA = { type: 'string', pattern: '^a_[A-Za-z0-9]{1,64}$' } as const;
const COLOR_SCHEMA = {
  type: 'string',
  pattern: '^(?:red|orange|yellow|green|blue|purple|pink|gray|#[0-9a-fA-F]{6})$',
} as const;

export const TOOL_SCHEMAS: Record<'d2_open' | 'd2_read_annotations' | 'd2_annotate' | 'd2_highlight' | 'd2_propose_edit', object> = {
  d2_open: {
    type: 'object',
    properties: { path: FILE_SCHEMA },
    required: ['path'],
    additionalProperties: false,
  },
  d2_read_annotations: {
    type: 'object',
    properties: {
      file: FILE_SCHEMA,
      includeResolved: { type: 'boolean' },
      targetPath: { type: 'string', minLength: 1, maxLength: 512 },
      includeProposals: { type: 'boolean' },
    },
    required: ['file'],
    additionalProperties: false,
  },
  d2_annotate: {
    oneOf: [
      {
        type: 'object',
        properties: {
          file: FILE_SCHEMA,
          action: { enum: ['add'] },
          target: TARGET_INPUT_SCHEMA,
          note: { type: 'string', maxLength: 2000 },
          status: { enum: [...STATUS_TAGS] },
          color: COLOR_SCHEMA,
          comment: { type: 'string', minLength: 1, maxLength: 4000 },
        },
        required: ['file', 'action', 'target'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          file: FILE_SCHEMA,
          action: { enum: ['reply'] },
          annotationId: ANNOTATION_ID_SCHEMA,
          comment: { type: 'string', minLength: 1, maxLength: 4000 },
        },
        required: ['file', 'action', 'annotationId', 'comment'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          file: FILE_SCHEMA,
          action: { enum: ['set'] },
          annotationId: ANNOTATION_ID_SCHEMA,
          note: { type: 'string', maxLength: 2000 },
          status: { enum: [...STATUS_TAGS] },
          color: COLOR_SCHEMA,
          resolved: { type: 'boolean' },
        },
        required: ['file', 'action', 'annotationId'],
        additionalProperties: false,
      },
    ],
  },
  d2_highlight: {
    type: 'object',
    properties: {
      file: FILE_SCHEMA,
      targets: { type: 'array', items: TARGET_INPUT_SCHEMA, minItems: 1, maxItems: 20 },
      style: { enum: [...HIGHLIGHT_STYLES] },
      message: { type: 'string', maxLength: 500 },
      ttlSeconds: { type: 'integer', minimum: 1, maximum: 86400 },
      clear: { type: 'boolean' },
    },
    required: ['file'],
    additionalProperties: false,
  },
  d2_propose_edit: {
    type: 'object',
    properties: {
      file: FILE_SCHEMA,
      title: { type: 'string', minLength: 1, maxLength: 120 },
      rationale: { type: 'string', maxLength: 2000 },
      diff: { type: 'string', minLength: 1, maxLength: 200000 },
      newContent: { type: 'string', maxLength: 500000 },
    },
    required: ['file', 'title'],
    additionalProperties: false,
  },
};

// ---------------------------------------------------------------------------
// validator (the subset of JSON Schema used above)
// ---------------------------------------------------------------------------

type Schema = Record<string, unknown>;

/**
 * The schema handed to OpenCode at registration. LLM providers (and OpenCode's own tool
 * validation) need `type: "object"` at the top level, which `d2_annotate`'s top-level `oneOf`
 * lacked. Variants are merged into one object (union of properties, `action` enums united,
 * `required` = fields every variant requires). The per-action rules are still enforced at
 * call time by `validateInput` against the strict `TOOL_SCHEMAS` oneOf.
 */
export function toRegistrationSchema(schema: object): object {
  const s = schema as Schema;
  if (!Array.isArray(s.oneOf)) return schema;
  const variants = s.oneOf as Schema[];
  const properties: Record<string, Schema> = {};
  for (const variant of variants) {
    for (const [key, sub] of Object.entries((variant.properties ?? {}) as Record<string, Schema>)) {
      const prev = properties[key];
      if (prev === undefined) properties[key] = sub;
      else if (Array.isArray(prev.enum) && Array.isArray(sub.enum)) {
        properties[key] = { ...prev, enum: [...new Set([...(prev.enum as unknown[]), ...(sub.enum as unknown[])])] };
      }
    }
  }
  const requiredSets = variants.map((v) => new Set((v.required ?? []) as string[]));
  const required = [...(requiredSets[0] ?? [])].filter((k) => requiredSets.every((r) => r.has(k)));
  return { type: 'object', properties, required, additionalProperties: false };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function validateSchema(schema: Schema, value: unknown, path: string): string | null {
  const at = path === '' ? 'input' : path;

  if (Array.isArray(schema.oneOf)) {
    const variants = schema.oneOf as Schema[];
    const matches = variants.filter((v) => validateSchema(v, value, path) === null).length;
    if (matches !== 1) return `${at}: must match exactly one allowed shape (matched ${matches})`;
    return null;
  }

  if (Array.isArray(schema.enum)) {
    if (!(schema.enum as unknown[]).some((x) => x === value)) {
      return `${at}: must be one of ${(schema.enum as unknown[]).map((x) => JSON.stringify(x)).join(', ')}`;
    }
  }

  const type = schema.type;
  if (type === 'object') {
    if (!isObject(value)) return `${at}: must be an object`;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const required of (schema.required ?? []) as string[]) {
      if (!(required in value)) return `${at}: missing required field "${required}"`;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) return `${at}: unknown field "${key}"`;
      }
    }
    for (const key of Object.keys(props)) {
      const sub = props[key];
      if (sub === undefined || !(key in value)) continue;
      const err = validateSchema(sub, value[key], path === '' ? key : `${path}.${key}`);
      if (err !== null) return err;
    }
    return null;
  }

  if (type === 'array') {
    if (!Array.isArray(value)) return `${at}: must be an array`;
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      return `${at}: needs at least ${schema.minItems} item(s)`;
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      return `${at}: allows at most ${schema.maxItems} item(s)`;
    }
    const items = schema.items as Schema | undefined;
    if (items !== undefined) {
      for (let i = 0; i < value.length; i++) {
        const err = validateSchema(items, value[i], `${path}[${i}]`);
        if (err !== null) return err;
      }
    }
    return null;
  }

  if (type === 'string') {
    if (typeof value !== 'string') return `${at}: must be a string`;
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      return `${at}: must be at least ${schema.minLength} character(s)`;
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      return `${at}: must be at most ${schema.maxLength} character(s)`;
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) {
      return `${at}: does not match the required format`;
    }
    return null;
  }

  if (type === 'integer' || type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${at}: must be a number`;
    if (type === 'integer' && !Number.isInteger(value)) return `${at}: must be an integer`;
    if (typeof schema.minimum === 'number' && value < schema.minimum) return `${at}: must be >= ${schema.minimum}`;
    if (typeof schema.maximum === 'number' && value > schema.maximum) return `${at}: must be <= ${schema.maximum}`;
    return null;
  }

  if (type === 'boolean') {
    if (typeof value !== 'boolean') return `${at}: must be a boolean`;
    return null;
  }

  return null;
}

/** Validate one tool input against TOOL_SCHEMAS plus the cross-field rules of §4.5. */
export function validateInput(
  name: keyof typeof TOOL_SCHEMAS,
  input: unknown,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  const err = validateSchema(TOOL_SCHEMAS[name] as Schema, input, '');
  if (err !== null) return { ok: false, reason: err };

  if (name === 'd2_annotate') {
    const a = input as { action: string; note?: string; status?: string; color?: string; comment?: string; resolved?: boolean };
    if (a.action === 'add' && a.note === undefined && a.status === undefined && a.color === undefined && a.comment === undefined) {
      return { ok: false, reason: 'add needs at least one of note, status, color or comment' };
    }
    if (a.action === 'set' && a.note === undefined && a.status === undefined && a.color === undefined && a.resolved === undefined) {
      return { ok: false, reason: 'set needs at least one of note, status, color or resolved' };
    }
  }
  if (name === 'd2_highlight') {
    const h = input as { clear?: boolean; targets?: unknown[] };
    if (h.clear !== true && (!Array.isArray(h.targets) || h.targets.length === 0)) {
      return { ok: false, reason: 'targets is required unless clear is true' };
    }
  }
  if (name === 'd2_propose_edit') {
    const p = input as { diff?: string; newContent?: string };
    if ((p.diff === undefined) === (p.newContent === undefined)) {
      return { ok: false, reason: 'exactly one of diff / newContent is required' };
    }
  }
  return { ok: true, value: input };
}
