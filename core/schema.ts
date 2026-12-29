/** The small part of JSON Schema the tools use, checked without eval so it runs under a strict CSP. */
export interface Schema {
  type: 'object' | 'string' | 'integer' | 'number' | 'boolean' | 'array';
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  items?: Schema;
  enum?: string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
}

export function validate(schema: Schema, value: unknown, path = ''): string[] {
  const at = path || 'input';
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [`${at} must be an object`];
      const v = value as Record<string, unknown>;
      const errors: string[] = [];
      for (const key of schema.required ?? []) if (!Object.hasOwn(v, key) || v[key] === undefined) errors.push(`${path ? path + '.' : ''}${key} is required`);
      for (const key of Object.keys(v)) {
        const child = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
        if (!child) errors.push(`"${key}" is not a field this tool accepts`);
        else if (v[key] !== undefined) errors.push(...validate(child, v[key], path ? `${path}.${key}` : key));
      }
      return errors;
    }
    case 'array': {
      if (!Array.isArray(value)) return [`${at} must be a list`];
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return [`${at} has too many entries`];
      return schema.items ? value.flatMap((x, i) => validate(schema.items!, x, `${at}[${i}]`)) : [];
    }
    case 'string': {
      if (typeof value !== 'string') return [`${at} must be text`];
      if (schema.enum && !schema.enum.includes(value)) return [`${at} must be one of ${schema.enum.join(', ')}`];
      if (schema.minLength !== undefined && value.trim().length < schema.minLength) return [`${at} is too short`];
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${at} is too long`];
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) return [`${at} is not in the expected form`];
      return [];
    }
    case 'boolean':
      return typeof value === 'boolean' ? [] : [`${at} must be true or false`];
    default: {
      if (typeof value !== 'number' || !Number.isFinite(value)) return [`${at} must be a number`];
      if (schema.type === 'integer' && !Number.isSafeInteger(value)) return [`${at} must be a whole number`];
      if (schema.minimum !== undefined && value < schema.minimum) return [`${at} must be at least ${schema.minimum}`];
      if (schema.maximum !== undefined && value > schema.maximum) return [`${at} must be at most ${schema.maximum}`];
      return [];
    }
  }
}
