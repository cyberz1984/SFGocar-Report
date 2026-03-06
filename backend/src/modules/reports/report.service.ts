import { getSalesforceConnection } from '../salesforce/salesforce.client.js';
import type { ReportDatasetInput, ReportFilterInput } from './report.schema.js';

const identifierRegex = /^[A-Za-z_][A-Za-z0-9_.]*$/;

function sanitizeIdentifier(identifier: string): string {
  if (!identifierRegex.test(identifier)) {
    throw new Error(`Identificador inválido: ${identifier}`);
  }

  return identifier;
}

function toSoqlValue(value: string | number | boolean): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Valor numérico inválido en filtro.');
    }

    return `${value}`;
  }

  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }

  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function toLikeValue(raw: string, mode: 'contains' | 'starts' | 'ends' | 'exact'): string {
  const escaped = raw.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  if (mode === 'contains') {
    return `'%${escaped}%'`;
  }

  if (mode === 'starts') {
    return `'${escaped}%'`;
  }

  if (mode === 'ends') {
    return `'%${escaped}'`;
  }

  return `'${escaped}'`;
}

function buildCondition(filter: ReportFilterInput): string {
  const field = sanitizeIdentifier(filter.field);

  if (filter.operator === 'IS NULL') {
    return `${field} = NULL`;
  }

  if (filter.operator === 'IS NOT NULL') {
    return `${field} != NULL`;
  }

  if (filter.operator === 'IN' || filter.operator === 'NOT IN') {
    if (!Array.isArray(filter.value) || filter.value.length === 0) {
      throw new Error(`El operador ${filter.operator} requiere una lista con al menos un valor.`);
    }

    const serialized = filter.value.map((value) => toSoqlValue(value)).join(', ');
    return `${field} ${filter.operator} (${serialized})`;
  }

  if (Array.isArray(filter.value) || filter.value === undefined) {
    throw new Error(`El operador ${filter.operator} requiere un valor simple.`);
  }

  if (filter.operator === 'CONTAINS') {
    if (typeof filter.value !== 'string') {
      throw new Error('CONTAINS requiere un valor de texto.');
    }

    return `${field} LIKE ${toLikeValue(filter.value, 'contains')}`;
  }

  if (filter.operator === 'STARTS_WITH') {
    if (typeof filter.value !== 'string') {
      throw new Error('STARTS_WITH requiere un valor de texto.');
    }

    return `${field} LIKE ${toLikeValue(filter.value, 'starts')}`;
  }

  if (filter.operator === 'ENDS_WITH') {
    if (typeof filter.value !== 'string') {
      throw new Error('ENDS_WITH requiere un valor de texto.');
    }

    return `${field} LIKE ${toLikeValue(filter.value, 'ends')}`;
  }

  if (filter.operator === 'LIKE') {
    if (typeof filter.value !== 'string') {
      throw new Error('LIKE requiere un valor de texto.');
    }

    return `${field} LIKE ${toLikeValue(filter.value, 'exact')}`;
  }

  return `${field} ${filter.operator} ${toSoqlValue(filter.value)}`;
}

function buildWhereClause(filters: ReportFilterInput[]): string {
  if (filters.length === 0) {
    return '';
  }

  let openBalance = 0;
  let expression = '';

  for (let index = 0; index < filters.length; index += 1) {
    const filter = filters[index];
    const openCount = filter.openParen ?? 0;
    const closeCount = filter.closeParen ?? 0;
    const condition = buildCondition(filter);
    const connector = index === 0 ? '' : ` ${filter.logicalOperator ?? 'AND'} `;
    const opening = '('.repeat(openCount);
    const closing = ')'.repeat(closeCount);

    openBalance += openCount;
    openBalance -= closeCount;

    if (openBalance < 0) {
      throw new Error('Los paréntesis de filtros están desbalanceados.');
    }

    expression += `${connector}${opening}${condition}${closing}`;
  }

  if (openBalance !== 0) {
    throw new Error('Los paréntesis de filtros están desbalanceados.');
  }

  return ` WHERE ${expression}`;
}

export function buildSoql(input: ReportDatasetInput): string {
  const objectName = sanitizeIdentifier(input.objectName);
  const fields = input.fields.map(sanitizeIdentifier).join(', ');
  const whereSegment = buildWhereClause(input.filters);

  const orderBySegment = input.orderBy
    ? ` ORDER BY ${sanitizeIdentifier(input.orderBy.field)} ${input.orderBy.direction}`
    : '';

  return `SELECT ${fields} FROM ${objectName}${whereSegment}${orderBySegment} LIMIT ${input.limit}`;
}

function extractPathValue(record: Record<string, unknown>, fieldPath: string): unknown {
  const segments = fieldPath.split('.');
  let cursor: unknown = record;

  for (const segment of segments) {
    if (!cursor || typeof cursor !== 'object') {
      return null;
    }

    cursor = (cursor as Record<string, unknown>)[segment];
  }

  if (cursor === undefined) {
    return null;
  }

  if (cursor && typeof cursor === 'object' && 'attributes' in (cursor as Record<string, unknown>)) {
    const { attributes, ...rest } = cursor as Record<string, unknown>;
    if (Object.keys(rest).length === 0) {
      return null;
    }

    return JSON.stringify(rest);
  }

  if (cursor && typeof cursor === 'object') {
    return JSON.stringify(cursor);
  }

  return cursor;
}

function normalizeRecord(record: Record<string, unknown>, requestedFields: string[]): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};

  for (const field of requestedFields) {
    normalized[field] = extractPathValue(record, field);
  }

  return normalized;
}

export async function runReport(input: ReportDatasetInput): Promise<{
  datasetId: string;
  name: string;
  objectName: string;
  soql: string;
  totalSize: number;
  done: boolean;
  records: Array<Record<string, unknown>>;
}> {
  const datasetName = input.name ?? input.objectName;
  const datasetId = input.datasetId ?? input.objectName;
  const soql = buildSoql(input);
  const conn = await getSalesforceConnection();
  const result = await conn.query<Record<string, unknown>>(soql);

  return {
    datasetId,
    name: datasetName,
    objectName: input.objectName,
    soql,
    totalSize: result.totalSize,
    done: result.done,
    records: result.records.map((record) => normalizeRecord(record, input.fields))
  };
}

export async function runMultiReport(datasets: ReportDatasetInput[]): Promise<{
  generatedAt: string;
  datasetCount: number;
  datasets: Array<{
    datasetId: string;
    name: string;
    objectName: string;
    soql: string;
    totalSize: number;
    done: boolean;
    records: Array<Record<string, unknown>>;
  }>;
}> {
  const results: Array<{
    datasetId: string;
    name: string;
    objectName: string;
    soql: string;
    totalSize: number;
    done: boolean;
    records: Array<Record<string, unknown>>;
  }> = [];

  for (const dataset of datasets) {
    const result = await runReport(dataset);
    results.push(result);
  }

  return {
    generatedAt: new Date().toISOString(),
    datasetCount: results.length,
    datasets: results
  };
}
