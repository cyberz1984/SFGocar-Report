import { useEffect, useMemo, useRef, useState } from 'react';
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import * as XLSX from 'xlsx';
import { fetchFields, fetchObjects, fetchReportSuggestions, runReport } from './api';
import type {
  FilterOperator,
  ReportFilter,
  ReportSuggestion,
  RunReportRequest,
  RunReportResponse,
  SalesforceField,
  SalesforceObject,
  SavedTemplate
} from './types';

const FILTER_OPERATORS: FilterOperator[] = [
  '=',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'LIKE',
  'IN',
  'NOT IN',
  'CONTAINS',
  'STARTS_WITH',
  'ENDS_WITH',
  'IS NULL',
  'IS NOT NULL'
];

const TEMPLATES_KEY = 'reporteador.templates.v2';
const LEGACY_TEMPLATES_KEY = 'reporteador.templates.v1';
const PIE_COLORS = ['#0f766e', '#0ea5e9', '#f59e0b', '#ef4444', '#7c3aed', '#14b8a6', '#84cc16', '#ec4899'];

type AppTab = 'builder' | 'suggestions';
type ViewMode = 'table' | 'bar' | 'pie' | 'line' | 'kpi' | 'relation';
type MetricMode = 'count' | 'sum' | 'avg';
type SeriesPoint = { name: string; value: number };
type RelationPoint = { name: string; value: number; left: string; right: string };

type ObjectRelation = {
  objectName: string;
  relationshipName: string;
  viaFieldName: string;
};

type SelectableField = {
  key: string;
  label: string;
  sourceObject: string;
  sourceObjectLabel: string;
  baseFieldName: string;
  filterable: boolean;
  type: string;
  isRelated: boolean;
  relationPath: string | null;
};

type LegacyTemplate = Omit<SavedTemplate, 'additionalObjects'> & {
  additionalObjects?: string[];
};

function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function safeFileName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function currentDateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildExportName(objectName: string, suffix: string): string {
  const base = safeFileName(objectName || 'reporte-salesforce') || 'reporte-salesforce';
  return `${base}-${suffix}-${currentDateStamp()}`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function parseValue(raw: string): string | number | boolean {
  const normalized = raw.trim();

  if (normalized.toLowerCase() === 'true') {
    return true;
  }

  if (normalized.toLowerCase() === 'false') {
    return false;
  }

  if (normalized !== '' && !Number.isNaN(Number(normalized))) {
    return Number(normalized);
  }

  return raw;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const normalized = value.replace(/,/g, '').trim();
    if (normalized === '') {
      return null;
    }

    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function formatMetric(value: number): string {
  return new Intl.NumberFormat('es-MX', {
    notation: Math.abs(value) >= 100000 ? 'compact' : 'standard',
    maximumFractionDigits: 2
  }).format(value);
}

function buildSeries(
  records: Array<Record<string, unknown>>,
  categoryField: string,
  metricMode: MetricMode,
  metricField: string
): SeriesPoint[] {
  if (!categoryField) {
    return [];
  }

  const grouped = new Map<string, { total: number; count: number }>();

  for (const record of records) {
    const rawCategory = record[categoryField];
    const category = String(rawCategory ?? '(Vacío)').trim() || '(Vacío)';

    if (!grouped.has(category)) {
      grouped.set(category, { total: 0, count: 0 });
    }

    const bucket = grouped.get(category)!;

    if (metricMode === 'count') {
      bucket.total += 1;
      bucket.count += 1;
      continue;
    }

    const numeric = toNumber(record[metricField]);
    if (numeric === null) {
      continue;
    }

    bucket.total += numeric;
    bucket.count += 1;
  }

  const points: SeriesPoint[] = [];

  for (const [name, data] of grouped.entries()) {
    if (metricMode !== 'count' && data.count === 0) {
      continue;
    }

    points.push({
      name,
      value: metricMode === 'avg' ? data.total / data.count : data.total
    });
  }

  return points;
}

function buildRelationSeries(
  records: Array<Record<string, unknown>>,
  leftField: string,
  rightField: string
): RelationPoint[] {
  if (!leftField || !rightField) {
    return [];
  }

  const grouped = new Map<string, { count: number; left: string; right: string }>();

  for (const record of records) {
    const leftValue = String(record[leftField] ?? '(Vacío)').trim() || '(Vacío)';
    const rightValue = String(record[rightField] ?? '(Vacío)').trim() || '(Vacío)';
    const key = `${leftValue}|||${rightValue}`;

    if (!grouped.has(key)) {
      grouped.set(key, { count: 0, left: leftValue, right: rightValue });
    }

    grouped.get(key)!.count += 1;
  }

  return [...grouped.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 20)
    .map((item) => ({
      name: `${item.left} -> ${item.right}`,
      value: item.count,
      left: item.left,
      right: item.right
    }));
}

function buildObjectRelations(mainFields: SalesforceField[]): ObjectRelation[] {
  const relations: ObjectRelation[] = [];

  for (const field of mainFields) {
    if (!field.relationshipName || !Array.isArray(field.referenceTo) || field.referenceTo.length === 0) {
      continue;
    }

    for (const targetObject of field.referenceTo) {
      relations.push({
        objectName: targetObject,
        relationshipName: field.relationshipName,
        viaFieldName: field.name
      });
    }
  }

  return relations;
}

function resolveSuggestionFieldKeys(
  suggestion: ReportSuggestion,
  selectableFields: SelectableField[],
  mainObject: string,
  additionalObjects: string[]
): string[] {
  if (selectableFields.length === 0) {
    return [];
  }

  const normalizedObjectOrder = [mainObject, ...additionalObjects].filter(Boolean);
  const normalize = (value: string): string => value.trim().toLowerCase();
  const byExactKey = new Map(selectableFields.map((field) => [normalize(field.key), field]));
  const selected: string[] = [];
  const selectedSet = new Set<string>();

  function pushField(field: SelectableField | undefined): void {
    if (!field || selectedSet.has(field.key)) {
      return;
    }

    selected.push(field.key);
    selectedSet.add(field.key);
  }

  function objectRank(objectName: string): number {
    const index = normalizedObjectOrder.indexOf(objectName);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  }

  function pickBest(candidates: SelectableField[]): SelectableField | undefined {
    if (candidates.length === 0) {
      return undefined;
    }

    return [...candidates].sort((a, b) => {
      const objectDiff = objectRank(a.sourceObject) - objectRank(b.sourceObject);
      if (objectDiff !== 0) {
        return objectDiff;
      }

      if (a.isRelated !== b.isRelated) {
        return a.isRelated ? -1 : 1;
      }

      return a.key.localeCompare(b.key, 'es', { sensitivity: 'base' });
    })[0];
  }

  for (const rawField of suggestion.recommendedFields) {
    const normalizedField = normalize(rawField);
    if (!normalizedField) {
      continue;
    }

    pushField(byExactKey.get(normalizedField));
    if (selectedSet.has(byExactKey.get(normalizedField)?.key ?? '')) {
      continue;
    }

    const lastToken = normalizedField.split('.').pop() ?? normalizedField;
    const candidates = selectableFields.filter(
      (field) => normalize(field.baseFieldName) === normalizedField || normalize(field.baseFieldName) === lastToken
    );

    pushField(pickBest(candidates));
  }

  if (selected.length === 0) {
    const fallback = selectableFields.slice(0, Math.min(8, selectableFields.length));
    for (const field of fallback) {
      pushField(field);
    }
  }

  return selected;
}

function buildKpi(records: Array<Record<string, unknown>>, metricMode: MetricMode, metricField: string): number | null {
  if (metricMode === 'count') {
    return records.length;
  }

  if (!metricField) {
    return null;
  }

  let total = 0;
  let count = 0;

  for (const record of records) {
    const numeric = toNumber(record[metricField]);
    if (numeric === null) {
      continue;
    }

    total += numeric;
    count += 1;
  }

  if (count === 0) {
    return null;
  }

  return metricMode === 'avg' ? total / count : total;
}

function normalizeTemplate(template: LegacyTemplate): SavedTemplate {
  const normalizedFilters = (template.filters ?? []).map((filter) => ({
    id: filter.id ?? randomId(),
    field: filter.field ?? '',
    operator: filter.operator ?? '=',
    value: filter.value ?? '',
    logicalOperator: filter.logicalOperator ?? 'AND',
    openParen: filter.openParen ?? 0,
    closeParen: filter.closeParen ?? 0
  }));

  return {
    name: template.name,
    objectName: template.objectName,
    additionalObjects: Array.isArray(template.additionalObjects) ? template.additionalObjects : [],
    selectedFields: Array.isArray(template.selectedFields) ? template.selectedFields : [],
    filters: normalizedFilters,
    limit: template.limit ?? 200,
    orderBy: template.orderBy
  };
}

function loadTemplates(): SavedTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY) ?? localStorage.getItem(LEGACY_TEMPLATES_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.map((item) => normalizeTemplate(item as LegacyTemplate));
  } catch {
    return [];
  }
}

function createEmptyFilter(defaultField = ''): ReportFilter {
  return {
    id: randomId(),
    field: defaultField,
    operator: '=',
    value: '',
    logicalOperator: 'AND',
    openParen: 0,
    closeParen: 0
  };
}

function operatorNeedsValue(operator: FilterOperator): boolean {
  return operator !== 'IS NULL' && operator !== 'IS NOT NULL';
}

function operatorNeedsArray(operator: FilterOperator): boolean {
  return operator === 'IN' || operator === 'NOT IN';
}

function toRequestFilters(filters: ReportFilter[]): RunReportRequest['datasets'][number]['filters'] {
  const normalized = filters
    .filter((filter) => filter.field.trim())
    .filter((filter) => {
      if (!operatorNeedsValue(filter.operator)) {
        return true;
      }

      return filter.value.trim() !== '';
    })
    .map((filter, index) => {
      if (!operatorNeedsValue(filter.operator)) {
        return {
          field: filter.field,
          operator: filter.operator,
          logicalOperator: index === 0 ? 'AND' : filter.logicalOperator,
          openParen: Math.max(0, Math.floor(filter.openParen || 0)),
          closeParen: Math.max(0, Math.floor(filter.closeParen || 0))
        };
      }

      if (operatorNeedsArray(filter.operator)) {
        const values = filter.value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
          .map(parseValue);

        return {
          field: filter.field,
          operator: filter.operator,
          value: values,
          logicalOperator: index === 0 ? 'AND' : filter.logicalOperator,
          openParen: Math.max(0, Math.floor(filter.openParen || 0)),
          closeParen: Math.max(0, Math.floor(filter.closeParen || 0))
        };
      }

      return {
        field: filter.field,
        operator: filter.operator,
        value: parseValue(filter.value),
        logicalOperator: index === 0 ? 'AND' : filter.logicalOperator,
        openParen: Math.max(0, Math.floor(filter.openParen || 0)),
        closeParen: Math.max(0, Math.floor(filter.closeParen || 0))
      };
    });

  return normalized;
}

export default function App() {
  const [appTab, setAppTab] = useState<AppTab>('builder');

  const [objects, setObjects] = useState<SalesforceObject[]>([]);
  const [fields, setFields] = useState<SalesforceField[]>([]);
  const [fieldsCache, setFieldsCache] = useState<Record<string, SalesforceField[]>>({});

  const [selectedObject, setSelectedObject] = useState('');
  const [additionalObjects, setAdditionalObjects] = useState<string[]>([]);
  const [additionalObjectSearch, setAdditionalObjectSearch] = useState('');
  const [selectedFields, setSelectedFields] = useState<string[]>([]);
  const [fieldSearch, setFieldSearch] = useState('');
  const [filters, setFilters] = useState<ReportFilter[]>([]);
  const [limit, setLimit] = useState(200);
  const [orderField, setOrderField] = useState('');
  const [orderDirection, setOrderDirection] = useState<'ASC' | 'DESC'>('ASC');

  const [templates, setTemplates] = useState<SavedTemplate[]>(loadTemplates);
  const [templateName, setTemplateName] = useState('');

  const [loadingObjects, setLoadingObjects] = useState(false);
  const [loadingFields, setLoadingFields] = useState(false);
  const [runningReport, setRunningReport] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const [reportResponse, setReportResponse] = useState<RunReportResponse | null>(null);

  const [suggestions, setSuggestions] = useState<ReportSuggestion[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [pendingSuggestion, setPendingSuggestion] = useState<ReportSuggestion | null>(null);
  const [applyingSuggestion, setApplyingSuggestion] = useState(false);

  const [errorMessage, setErrorMessage] = useState('');

  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [categoryField, setCategoryField] = useState('');
  const [metricMode, setMetricMode] = useState<MetricMode>('count');
  const [metricField, setMetricField] = useState('');
  const [relationLeftField, setRelationLeftField] = useState('');
  const [relationRightField, setRelationRightField] = useState('');

  const exportRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLoadingObjects(true);
    fetchObjects()
      .then((data) => setObjects(data))
      .catch((error) => setErrorMessage(error.message))
      .finally(() => setLoadingObjects(false));
  }, []);

  useEffect(() => {
    if (!selectedObject) {
      setFields([]);
      setSelectedFields([]);
      setFilters([]);
      setOrderField('');
      return;
    }

    setLoadingFields(true);
    fetchFields(selectedObject)
      .then((data) => {
        setFields(data);
        setFieldsCache((current) => ({ ...current, [selectedObject]: data }));
        setSelectedFields([]);
        setFilters([]);
        setOrderField('');
      })
      .catch((error) => setErrorMessage(error.message))
      .finally(() => setLoadingFields(false));
  }, [selectedObject]);

  useEffect(() => {
    if (!selectedObject) {
      return;
    }

    setAdditionalObjects((current) => current.filter((item) => item !== selectedObject));
  }, [selectedObject]);

  useEffect(() => {
    if (!selectedObject || additionalObjects.length === 0) {
      return;
    }

    for (const objectName of additionalObjects) {
      void ensureFields(objectName).catch((error) => {
        const message = error instanceof Error ? error.message : 'No se pudieron cargar campos de objeto relacionado.';
        setErrorMessage(message);
      });
    }
  }, [selectedObject, additionalObjects.join(',')]);

  const reportDatasets = reportResponse?.datasets ?? [];

  const currentDataset = reportDatasets[0] ?? null;

  const objectByName = useMemo(() => {
    return new Map(objects.map((item) => [item.name, item]));
  }, [objects]);

  const mainObjectRelations = useMemo(() => buildObjectRelations(fields), [fields]);

  const relationsByObject = useMemo(() => {
    const grouped: Record<string, ObjectRelation[]> = {};

    for (const relation of mainObjectRelations) {
      if (!grouped[relation.objectName]) {
        grouped[relation.objectName] = [];
      }

      const exists = grouped[relation.objectName].some(
        (item) => item.relationshipName === relation.relationshipName && item.viaFieldName === relation.viaFieldName
      );

      if (!exists) {
        grouped[relation.objectName].push(relation);
      }
    }

    return grouped;
  }, [mainObjectRelations]);

  const relatedObjectNames = useMemo(() => new Set(Object.keys(relationsByObject)), [relationsByObject]);

  const additionalObjectOptions = useMemo(() => {
    const term = additionalObjectSearch.trim().toLowerCase();

    return objects
      .filter((item) => item.name !== selectedObject)
      .map((item) => ({
        ...item,
        isRelated: relatedObjectNames.has(item.name),
        relationCount: relationsByObject[item.name]?.length ?? 0
      }))
      .filter((item) => {
        if (!term) {
          return true;
        }

        return item.name.toLowerCase().includes(term) || item.label.toLowerCase().includes(term);
      })
      .sort((a, b) => {
        if (a.isRelated !== b.isRelated) {
          return a.isRelated ? -1 : 1;
        }

        return a.label.localeCompare(b.label, 'es', { sensitivity: 'base' });
      });
  }, [objects, selectedObject, additionalObjectSearch, relatedObjectNames, relationsByObject]);

  const selectableFields = useMemo(() => {
    if (!selectedObject) {
      return [];
    }

    const selectedAdditionalSet = new Set(additionalObjects);
    const mainObjectLabel = objectByName.get(selectedObject)?.label ?? selectedObject;
    const combined: SelectableField[] = [];
    const usedKeys = new Set<string>();

    for (const field of fields) {
      combined.push({
        key: field.name,
        label: field.label,
        sourceObject: selectedObject,
        sourceObjectLabel: mainObjectLabel,
        baseFieldName: field.name,
        filterable: field.filterable,
        type: field.type,
        isRelated: false,
        relationPath: null
      });
      usedKeys.add(field.name);
    }

    for (const objectName of additionalObjects) {
      const relationDefs = relationsByObject[objectName] ?? [];
      const objectFields = fieldsCache[objectName] ?? [];
      const sourceObjectLabel = objectByName.get(objectName)?.label ?? objectName;

      if (relationDefs.length === 0 || objectFields.length === 0) {
        continue;
      }

      for (const relationDef of relationDefs) {
        for (const field of objectFields) {
          const key = `${relationDef.relationshipName}.${field.name}`;
          if (usedKeys.has(key)) {
            continue;
          }

          combined.push({
            key,
            label: field.label,
            sourceObject: objectName,
            sourceObjectLabel,
            baseFieldName: field.name,
            filterable: field.filterable,
            type: field.type,
            isRelated: true,
            relationPath: relationDef.relationshipName
          });
          usedKeys.add(key);
        }
      }
    }

    return combined.sort((a, b) => {
      if (a.isRelated !== b.isRelated) {
        return a.isRelated ? -1 : 1;
      }

      const aAdditionalRank = selectedAdditionalSet.has(a.sourceObject) ? 0 : 1;
      const bAdditionalRank = selectedAdditionalSet.has(b.sourceObject) ? 0 : 1;
      if (aAdditionalRank !== bAdditionalRank) {
        return aAdditionalRank - bAdditionalRank;
      }

      const objectDiff = a.sourceObjectLabel.localeCompare(b.sourceObjectLabel, 'es', { sensitivity: 'base' });
      if (objectDiff !== 0) {
        return objectDiff;
      }

      return a.label.localeCompare(b.label, 'es', { sensitivity: 'base' });
    });
  }, [selectedObject, additionalObjects, fields, fieldsCache, relationsByObject, objectByName]);

  const selectableFieldMap = useMemo(() => {
    return new Map(selectableFields.map((field) => [field.key, field]));
  }, [selectableFields]);

  const filterableSelectableFields = useMemo(() => {
    return selectableFields.filter((field) => field.filterable);
  }, [selectableFields]);

  const allSelectedAdditionalLoaded = useMemo(() => {
    return additionalObjects.every((objectName) => {
      const hasDirectRelation = (relationsByObject[objectName]?.length ?? 0) > 0;
      if (!hasDirectRelation) {
        return true;
      }

      return Object.prototype.hasOwnProperty.call(fieldsCache, objectName);
    });
  }, [additionalObjects, relationsByObject, fieldsCache]);

  const unresolvedAdditionalObjects = useMemo(() => {
    return additionalObjects.filter((objectName) => (relationsByObject[objectName]?.length ?? 0) === 0);
  }, [additionalObjects, relationsByObject]);

  useEffect(() => {
    if (!selectedObject || !allSelectedAdditionalLoaded) {
      return;
    }

    const allowed = new Set(selectableFields.map((field) => field.key));

    setSelectedFields((current) => current.filter((fieldName) => allowed.has(fieldName)));
    setFilters((current) => current.filter((filter) => !filter.field || allowed.has(filter.field)));
    setOrderField((current) => (current && !allowed.has(current) ? '' : current));
  }, [selectedObject, allSelectedAdditionalLoaded, selectableFields]);

  const visibleFields = useMemo(() => {
    const term = fieldSearch.trim().toLowerCase();
    if (!term) {
      return selectableFields;
    }

    return selectableFields.filter((field) => {
      return (
        field.key.toLowerCase().includes(term) ||
        field.label.toLowerCase().includes(term) ||
        field.sourceObject.toLowerCase().includes(term) ||
        field.sourceObjectLabel.toLowerCase().includes(term)
      );
    });
  }, [selectableFields, fieldSearch]);

  const tableColumns = useMemo(() => {
    if (!currentDataset || currentDataset.records.length === 0) {
      return [];
    }

    const recordColumns = Object.keys(currentDataset.records[0]);

    if (selectedFields.length > 0) {
      const chosen = selectedFields.filter((fieldName) => recordColumns.includes(fieldName));
      if (chosen.length > 0) {
        return chosen;
      }
    }

    return recordColumns;
  }, [currentDataset, selectedFields]);

  const numericColumns = useMemo(() => {
    if (!currentDataset || currentDataset.records.length === 0) {
      return [];
    }

    const sample = currentDataset.records.slice(0, 60);

    return tableColumns.filter((column) => {
      return sample.some((record) => toNumber(record[column]) !== null);
    });
  }, [currentDataset, tableColumns]);

  const chartSeries = useMemo(() => {
    if (!currentDataset || currentDataset.records.length === 0) {
      return [];
    }

    return buildSeries(currentDataset.records, categoryField, metricMode, metricField);
  }, [currentDataset, categoryField, metricMode, metricField]);

  const relationSeries = useMemo(() => {
    if (!currentDataset || currentDataset.records.length === 0) {
      return [];
    }

    if (!relationLeftField || !relationRightField || relationLeftField === relationRightField) {
      return [];
    }

    return buildRelationSeries(currentDataset.records, relationLeftField, relationRightField);
  }, [currentDataset, relationLeftField, relationRightField]);

  const kpiValue = useMemo(() => {
    if (!currentDataset) {
      return null;
    }

    return buildKpi(currentDataset.records, metricMode, metricField);
  }, [currentDataset, metricMode, metricField]);

  useEffect(() => {
    if (tableColumns.length === 0) {
      setCategoryField('');
      setMetricField('');
      setRelationLeftField('');
      setRelationRightField('');
      return;
    }

    setCategoryField((current) => (current && tableColumns.includes(current) ? current : tableColumns[0]));
    setMetricField((current) => (current && numericColumns.includes(current) ? current : numericColumns[0] ?? ''));
    setRelationLeftField((current) => {
      if (current && tableColumns.includes(current)) {
        return current;
      }

      return tableColumns.find((column) => !column.includes('.')) ?? tableColumns[0];
    });
    setRelationRightField((current) => {
      if (current && tableColumns.includes(current)) {
        return current;
      }

      const preferred = tableColumns.find((column) => column.includes('.'));
      if (preferred) {
        return preferred;
      }

      return tableColumns[1] ?? tableColumns[0];
    });
  }, [tableColumns, numericColumns]);

  useEffect(() => {
    if (!relationLeftField || !relationRightField || relationLeftField !== relationRightField) {
      return;
    }

    const alternative = tableColumns.find((column) => column !== relationLeftField);
    if (alternative) {
      setRelationRightField(alternative);
    }
  }, [relationLeftField, relationRightField, tableColumns]);

  function persistTemplates(nextTemplates: SavedTemplate[]): void {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(nextTemplates));
    setTemplates(nextTemplates);
  }

  function toggleField(fieldName: string): void {
    setSelectedFields((current) => {
      if (current.includes(fieldName)) {
        return current.filter((name) => name !== fieldName);
      }

      return [...current, fieldName];
    });
  }

  function toggleAdditionalObject(objectName: string): void {
    setAdditionalObjects((current) => {
      if (current.includes(objectName)) {
        return current.filter((item) => item !== objectName);
      }

      return [...current, objectName];
    });
  }

  function addFilter(): void {
    const defaultField = filterableSelectableFields[0]?.key ?? '';
    setFilters((current) => [...current, createEmptyFilter(defaultField)]);
  }

  function removeFilter(id: string): void {
    setFilters((current) => current.filter((filter) => filter.id !== id));
  }

  function updateFilter(id: string, patch: Partial<ReportFilter>): void {
    setFilters((current) =>
      current.map((filter) => {
        if (filter.id !== id) {
          return filter;
        }

        return { ...filter, ...patch };
      })
    );
  }

  function saveTemplate(): void {
    if (!templateName.trim() || !selectedObject || selectedFields.length === 0) {
      setErrorMessage('Define nombre, objeto y campos antes de guardar plantilla.');
      return;
    }

    const template: SavedTemplate = {
      name: templateName.trim(),
      objectName: selectedObject,
      additionalObjects,
      selectedFields,
      filters,
      limit,
      orderBy: orderField
        ? {
            field: orderField,
            direction: orderDirection
          }
        : undefined
    };

    const next = [template, ...templates.filter((item) => item.name !== template.name)].slice(0, 20);
    persistTemplates(next);
    setTemplateName('');
  }

  function applyTemplate(template: SavedTemplate): void {
    setSelectedObject(template.objectName);
    setAdditionalObjects(template.additionalObjects ?? []);

    setTimeout(() => {
      setSelectedFields(template.selectedFields);
      setFilters(template.filters);
      setLimit(template.limit);
      setOrderField(template.orderBy?.field ?? '');
      setOrderDirection(template.orderBy?.direction ?? 'ASC');
    }, 250);
  }

  async function ensureFields(objectName: string): Promise<SalesforceField[]> {
    const cached = fieldsCache[objectName];
    if (cached) {
      return cached;
    }

    try {
      const fetched = await fetchFields(objectName);
      setFieldsCache((current) => ({ ...current, [objectName]: fetched }));
      return fetched;
    } catch (error) {
      setFieldsCache((current) => ({ ...current, [objectName]: [] }));
      throw error;
    }
  }

  async function handleRunReport(
    forcedFields?: string[],
    forcedFilters?: ReportFilter[],
    forcedOrderField?: string
  ): Promise<void> {
    setErrorMessage('');
    setReportResponse(null);

    if (!selectedObject) {
      setErrorMessage('Selecciona un objeto principal de Salesforce.');
      return;
    }

    const requestedFields = forcedFields ?? selectedFields;
    const availableSelectedFields = requestedFields.filter((fieldName) => selectableFieldMap.has(fieldName));
    if (availableSelectedFields.length === 0) {
      setErrorMessage('Selecciona al menos un campo válido para el reporte.');
      return;
    }

    const normalizedFilters = forcedFilters ? toRequestFilters(forcedFilters) : toRequestFilters(filters);
    const normalizedOrderField = forcedOrderField !== undefined ? forcedOrderField : orderField;

    const datasets: RunReportRequest['datasets'] = [
      {
        datasetId: `main-${selectedObject}`,
        name:
          additionalObjects.length > 0
            ? `Reporte combinado: ${selectedObject} + ${additionalObjects.length} relacionado(s)`
            : `Reporte: ${selectedObject}`,
        objectName: selectedObject,
        fields: availableSelectedFields,
        filters: normalizedFilters,
        limit,
        orderBy: normalizedOrderField
          ? {
              field: normalizedOrderField,
              direction: orderDirection
            }
          : undefined
      }
    ];

    try {
      setRunningReport(true);
      const result = await runReport({ datasets });
      setReportResponse(result);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Error al ejecutar reporte.');
    } finally {
      setRunningReport(false);
    }
  }

  async function handleLoadSuggestions(): Promise<void> {
    setErrorMessage('');

    const objectNames = [selectedObject, ...additionalObjects].filter(Boolean);
    if (objectNames.length === 0) {
      setSuggestions([]);
      return;
    }

    try {
      setLoadingSuggestions(true);
      const result = await fetchReportSuggestions(objectNames);
      setSuggestions(result);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'No se pudieron cargar sugerencias.');
    } finally {
      setLoadingSuggestions(false);
    }
  }

  function handleApplySuggestion(suggestion: ReportSuggestion): void {
    if (runningReport || applyingSuggestion) {
      return;
    }

    if (!suggestion.objects || suggestion.objects.length === 0 || !suggestion.objects[0]) {
      setErrorMessage('La sugerencia no contiene un objeto principal válido.');
      return;
    }

    const mainObject = suggestion.objects[0];
    const extras = suggestion.objects.slice(1).filter((objectName) => objectName && objectName !== mainObject);

    setErrorMessage('');
    setAppTab('builder');
    setReportResponse(null);
    setSelectedObject(mainObject);
    setAdditionalObjects(extras);
    setPendingSuggestion(suggestion);
    setApplyingSuggestion(true);
  }

  useEffect(() => {
    if (!pendingSuggestion) {
      return;
    }

    if (loadingFields || !allSelectedAdditionalLoaded) {
      return;
    }

    if (!selectedObject || selectedObject !== pendingSuggestion.objects[0]) {
      return;
    }

    if (selectableFields.length === 0) {
      setErrorMessage('No hay campos disponibles para aplicar la sugerencia.');
      setPendingSuggestion(null);
      setApplyingSuggestion(false);
      return;
    }

    const resolvedFields = resolveSuggestionFieldKeys(pendingSuggestion, selectableFields, selectedObject, additionalObjects);
    if (resolvedFields.length === 0) {
      setErrorMessage('No se pudieron resolver campos válidos para esta sugerencia.');
      setPendingSuggestion(null);
      setApplyingSuggestion(false);
      return;
    }

    setSelectedFields(resolvedFields);
    setFilters([]);
    setOrderField('');

    const suggestedView = pendingSuggestion.recommendedView;
    setViewMode(suggestedView);

    if (suggestedView === 'relation') {
      const left = resolvedFields.find((field) => !field.includes('.')) ?? resolvedFields[0] ?? '';
      const right = resolvedFields.find((field) => field !== left && field.includes('.')) ?? resolvedFields.find((field) => field !== left) ?? '';
      setRelationLeftField(left);
      setRelationRightField(right);
    }

    setPendingSuggestion(null);
    void handleRunReport(resolvedFields, [], '').finally(() => setApplyingSuggestion(false));
  }, [pendingSuggestion, loadingFields, allSelectedAdditionalLoaded, selectedObject, selectableFields, additionalObjects]);

  useEffect(() => {
    if (appTab === 'suggestions') {
      void handleLoadSuggestions();
    }
  }, [appTab, selectedObject, additionalObjects.join(',')]);

  function getExportRows(datasetId: string): Array<Record<string, string | number | boolean | null>> {
    const dataset = reportDatasets.find((item) => item.datasetId === datasetId);
    if (!dataset || dataset.records.length === 0) {
      return [];
    }

    const columns = Object.keys(dataset.records[0]);

    return dataset.records.map((record) => {
      const row: Record<string, string | number | boolean | null> = {};

      for (const column of columns) {
        const raw = record[column];

        if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
          row[column] = raw;
        } else if (raw === null || raw === undefined) {
          row[column] = null;
        } else {
          row[column] = JSON.stringify(raw);
        }
      }

      return row;
    });
  }

  async function runExport(action: () => Promise<void>): Promise<void> {
    setErrorMessage('');
    setIsExporting(true);

    try {
      await action();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'No se pudo exportar el reporte.');
    } finally {
      setIsExporting(false);
    }
  }

  async function exportAsPng(): Promise<void> {
    if (!exportRef.current || !currentDataset) {
      throw new Error('No se encontró contenido para exportar imagen.');
    }

    const canvas = await html2canvas(exportRef.current, {
      backgroundColor: '#ffffff',
      scale: 2,
      useCORS: true,
      logging: false
    });

    const imageUrl = canvas.toDataURL('image/png');
    const imageBlob = await fetch(imageUrl).then((response) => response.blob());
    downloadBlob(imageBlob, `${buildExportName(currentDataset.objectName, 'reporte')}.png`);
  }

  async function exportAsPdf(): Promise<void> {
    if (!exportRef.current || !currentDataset) {
      throw new Error('No se encontró contenido para exportar PDF.');
    }

    const canvas = await html2canvas(exportRef.current, {
      backgroundColor: '#ffffff',
      scale: 2,
      useCORS: true,
      logging: false
    });

    const imageData = canvas.toDataURL('image/png');
    const pdf = new jsPDF('p', 'mm', 'a4');
    const margin = 10;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const usableWidth = pageWidth - margin * 2;
    const usableHeight = pageHeight - margin * 2;
    const renderedHeight = (canvas.height * usableWidth) / canvas.width;

    let remainingHeight = renderedHeight;
    let offsetY = 0;

    pdf.addImage(imageData, 'PNG', margin, margin - offsetY, usableWidth, renderedHeight, undefined, 'FAST');
    remainingHeight -= usableHeight;
    offsetY += usableHeight;

    while (remainingHeight > 0) {
      pdf.addPage();
      pdf.addImage(imageData, 'PNG', margin, margin - offsetY, usableWidth, renderedHeight, undefined, 'FAST');
      remainingHeight -= usableHeight;
      offsetY += usableHeight;
    }

    pdf.save(`${buildExportName(currentDataset.objectName, 'reporte')}.pdf`);
  }

  async function exportAsExcel(): Promise<void> {
    if (reportDatasets.length === 0) {
      throw new Error('No hay datos para exportar a Excel.');
    }

    const workbook = XLSX.utils.book_new();

    for (const dataset of reportDatasets) {
      const rows = getExportRows(dataset.datasetId);
      if (rows.length === 0) {
        continue;
      }

      const worksheet = XLSX.utils.json_to_sheet(rows);
      const sheetName = safeFileName(dataset.objectName).slice(0, 30) || dataset.datasetId.slice(0, 30);
      XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
    }

    XLSX.writeFile(workbook, `${buildExportName(selectedObject || 'reporte', 'multi-objeto')}.xlsx`);
  }

  async function exportAsCsv(): Promise<void> {
    if (!currentDataset) {
      throw new Error('No hay datos para exportar CSV.');
    }

    const rows = getExportRows(currentDataset.datasetId);
    if (rows.length === 0) {
      throw new Error('No hay datos para exportar CSV.');
    }

    const worksheet = XLSX.utils.json_to_sheet(rows);
    const csv = XLSX.utils.sheet_to_csv(worksheet);
    const csvWithBom = `\uFEFF${csv}`;
    const csvBlob = new Blob([csvWithBom], { type: 'text/csv;charset=utf-8;' });

    downloadBlob(csvBlob, `${buildExportName(currentDataset.objectName, 'reporte')}.csv`);
  }

  async function exportAsDiagramSvg(): Promise<void> {
    if (!chartRef.current || !currentDataset) {
      throw new Error('No hay diagrama disponible para exportar.');
    }

    const svg = chartRef.current.querySelector('svg');
    if (!svg) {
      throw new Error('No se encontró el SVG del diagrama.');
    }

    const serializer = new XMLSerializer();
    let source = serializer.serializeToString(svg);

    if (!source.includes('xmlns="http://www.w3.org/2000/svg"')) {
      source = source.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }

    if (!source.includes('xmlns:xlink="http://www.w3.org/1999/xlink"')) {
      source = source.replace('<svg', '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
    }

    const svgBlob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
    downloadBlob(svgBlob, `${buildExportName(currentDataset.objectName, 'diagrama')}.svg`);
  }

  const needsCategory = viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie';
  const needsMetricField = metricMode !== 'count';
  const chartRows = chartSeries.slice(0, 20);
  const relationRows = relationSeries.slice(0, 20);
  const hasRows = !!currentDataset && currentDataset.records.length > 0;

  const canExportDiagram =
    ((viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie') &&
      (!needsMetricField || !!metricField) &&
      !!categoryField &&
      chartRows.length > 0) ||
    (viewMode === 'relation' && !!relationLeftField && !!relationRightField && relationRows.length > 0);

  return (
    <main className="layout">
      <header className="top-shell">
        <div className="top-main">
          <div className="brand">
            <img className="brand-logo" src="/logo_GO.jpg" alt="Logo de empresa" />
          </div>
          <h1 className="page-title">SFGocar Report</h1>
        </div>
        <div className="top-nav">
          <div className="tabs">
            <button type="button" className={appTab === 'builder' ? 'tab active' : 'tab'} onClick={() => setAppTab('builder')}>
              Constructor
            </button>
            <button
              type="button"
              className={appTab === 'suggestions' ? 'tab active' : 'tab'}
              onClick={() => setAppTab('suggestions')}
            >
              Sugerencias
            </button>
          </div>
          <div className="user-pill">Panel de reportes</div>
        </div>
      </header>

      {appTab === 'builder' ? (
        <>
          <section className="card">
            <div className="grid two">
              <label>
                Objeto principal
                <select value={selectedObject} onChange={(event) => setSelectedObject(event.target.value)}>
                  <option value="">Selecciona un objeto...</option>
                  {objects.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.label} ({item.name})
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Objetos adicionales (multi-objeto)
                <div className="object-picker">
                  <input
                    value={additionalObjectSearch}
                    onChange={(event) => setAdditionalObjectSearch(event.target.value)}
                    placeholder="Buscar objeto relacionado..."
                  />
                  <div className="object-picker-list">
                    {additionalObjectOptions.map((item) => (
                      <label key={item.name} className="object-option">
                        <input
                          type="checkbox"
                          checked={additionalObjects.includes(item.name)}
                          onChange={() => toggleAdditionalObject(item.name)}
                        />
                        <span>
                          {item.label} ({item.name}) {item.isRelated ? `• Relacionado (${item.relationCount})` : ''}
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="object-selected">
                    {additionalObjects.length === 0 ? (
                      <small>Sin objetos adicionales seleccionados.</small>
                    ) : (
                      additionalObjects.map((objectName) => (
                        <button
                          type="button"
                          key={objectName}
                          className="object-chip"
                          onClick={() => toggleAdditionalObject(objectName)}
                          title="Quitar objeto"
                        >
                          {objectName} ×
                        </button>
                      ))
                    )}
                  </div>
                  {unresolvedAdditionalObjects.length > 0 ? (
                    <small className="status">
                      Sin relación directa desde {selectedObject}: {unresolvedAdditionalObjects.join(', ')}. Sus campos no aparecerán en el
                      selector combinado.
                    </small>
                  ) : null}
                </div>
              </label>
            </div>

            <div className="grid two" style={{ marginTop: 10 }}>
              <label>
                Buscar campo
                <input
                  value={fieldSearch}
                  onChange={(event) => setFieldSearch(event.target.value)}
                  placeholder="Ej. Amount, CreatedDate"
                />
              </label>

              <label>
                Límite de filas
                <input
                  type="number"
                  min={1}
                  max={2000}
                  value={limit}
                  onChange={(event) => setLimit(Number(event.target.value) || 200)}
                />
              </label>
            </div>

            <div className="toolbar">
              <button type="button" onClick={addFilter} disabled={!selectedObject || loadingFields || filterableSelectableFields.length === 0}>
                Agregar filtro
              </button>

              <label className="inline">
                Orden
                <select value={orderField} onChange={(event) => setOrderField(event.target.value)}>
                  <option value="">Sin orden</option>
                  {selectedFields.map((fieldName) => {
                    const fieldMeta = selectableFieldMap.get(fieldName);
                    const optionText = fieldMeta ? `${fieldMeta.sourceObjectLabel} · ${fieldMeta.label}` : fieldName;

                    return (
                      <option key={fieldName} value={fieldName}>
                        {optionText}
                      </option>
                    );
                  })}
                </select>
              </label>

              <label className="inline">
                Dirección
                <select value={orderDirection} onChange={(event) => setOrderDirection(event.target.value as 'ASC' | 'DESC')}>
                  <option value="ASC">ASC</option>
                  <option value="DESC">DESC</option>
                </select>
              </label>
            </div>

            {filters.length > 0 && (
              <div className="filters">
                {filters.map((filter, index) => (
                  <div key={filter.id} className="filter-row advanced">
                    <select value={filter.field} onChange={(event) => updateFilter(filter.id, { field: event.target.value })}>
                      <option value="">Campo...</option>
                      {filterableSelectableFields.map((field) => (
                        <option key={field.key} value={field.key}>
                          {field.sourceObjectLabel} · {field.label} ({field.key})
                        </option>
                      ))}
                    </select>

                    <select
                      value={filter.operator}
                      onChange={(event) => updateFilter(filter.id, { operator: event.target.value as FilterOperator })}
                    >
                      {FILTER_OPERATORS.map((operator) => (
                        <option key={operator} value={operator}>
                          {operator}
                        </option>
                      ))}
                    </select>

                    <input
                      value={filter.value}
                      onChange={(event) => updateFilter(filter.id, { value: event.target.value })}
                      disabled={!operatorNeedsValue(filter.operator)}
                      placeholder={
                        operatorNeedsArray(filter.operator)
                          ? 'a,b,c'
                          : operatorNeedsValue(filter.operator)
                            ? 'valor'
                            : 'Sin valor'
                      }
                    />

                    <select
                      value={filter.logicalOperator}
                      onChange={(event) =>
                        updateFilter(filter.id, {
                          logicalOperator: event.target.value as 'AND' | 'OR'
                        })
                      }
                      disabled={index === 0}
                    >
                      <option value="AND">AND</option>
                      <option value="OR">OR</option>
                    </select>

                    <label className="paren-field">
                      (
                      <input
                        type="number"
                        min={0}
                        max={4}
                        value={filter.openParen}
                        onChange={(event) => updateFilter(filter.id, { openParen: Number(event.target.value) || 0 })}
                      />
                    </label>

                    <label className="paren-field">
                      )
                      <input
                        type="number"
                        min={0}
                        max={4}
                        value={filter.closeParen}
                        onChange={(event) => updateFilter(filter.id, { closeParen: Number(event.target.value) || 0 })}
                      />
                    </label>

                    <button type="button" className="ghost danger" onClick={() => removeFilter(filter.id)}>
                      Quitar
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="field-grid">
              {loadingFields ? <p className="status">Cargando campos del objeto principal...</p> : null}
              {!loadingFields && additionalObjects.length > 0 && !allSelectedAdditionalLoaded ? (
                <p className="status">Cargando campos de objetos relacionados para el selector combinado...</p>
              ) : null}
              {!loadingFields && visibleFields.length === 0 ? <p className="status">Sin campos para mostrar.</p> : null}

              {visibleFields.map((field) => {
                const active = selectedFields.includes(field.key);

                return (
                  <button
                    type="button"
                    key={field.key}
                    className={`field-chip${field.isRelated ? ' related' : ''}${active ? ' active' : ''}`}
                    onClick={() => toggleField(field.key)}
                  >
                    <strong>
                      {field.sourceObjectLabel} · {field.label}
                    </strong>
                    <span>{field.key}</span>
                    <span>{field.isRelated ? `Relacionado por ${field.relationPath}` : 'Campo del objeto principal'}</span>
                  </button>
                );
              })}
            </div>

            <div className="toolbar">
              <input
                value={templateName}
                onChange={(event) => setTemplateName(event.target.value)}
                placeholder="Nombre de plantilla"
              />
              <button type="button" onClick={saveTemplate}>
                Guardar plantilla
              </button>
              <button type="button" className="primary" onClick={handleRunReport} disabled={runningReport || loadingObjects}>
                {runningReport ? 'Ejecutando...' : 'Generar reporte'}
              </button>
            </div>

            {templates.length > 0 && (
              <div className="template-list">
                {templates.map((template) => (
                  <button type="button" key={template.name} className="ghost" onClick={() => applyTemplate(template)}>
                    {template.name}
                  </button>
                ))}
              </div>
            )}

            {errorMessage ? <p className="error">{errorMessage}</p> : null}
          </section>

          <section className="card">
            <h2>Resultado</h2>
            {!reportResponse ? <p className="status">Aún no hay resultados.</p> : null}

            {reportResponse ? (
              <>
                <div className="export-actions">
                  <button type="button" onClick={() => void runExport(exportAsPng)} disabled={!hasRows || isExporting}>
                    IMG (PNG)
                  </button>
                  <button type="button" onClick={() => void runExport(exportAsPdf)} disabled={!hasRows || isExporting}>
                    PDF
                  </button>
                  <button type="button" onClick={() => void runExport(exportAsExcel)} disabled={reportDatasets.length === 0 || isExporting}>
                    Excel (XLSX)
                  </button>
                  <button type="button" onClick={() => void runExport(exportAsCsv)} disabled={!hasRows || isExporting}>
                    CSV
                  </button>
                  <button type="button" onClick={() => void runExport(exportAsDiagramSvg)} disabled={!canExportDiagram || isExporting}>
                    Diagrama (SVG)
                  </button>
                </div>

                {currentDataset ? (
                  <div ref={exportRef}>
                    <div className="export-head">
                      <img className="export-logo" src="/logo_GO.jpg" alt="Logo de empresa" />
                      <h3 className="export-title">SFGocar Report</h3>
                    </div>
                    <p className="status">Objeto: {currentDataset.objectName}</p>
                    <p className="status">SOQL: {currentDataset.soql}</p>
                    <p className="status">Registros: {currentDataset.totalSize}</p>

                    <div className="viz-controls">
                      <label>
                        Vista
                        <select value={viewMode} onChange={(event) => setViewMode(event.target.value as ViewMode)}>
                          <option value="table">Tabla</option>
                          <option value="bar">Barras</option>
                          <option value="pie">Pie Chart</option>
                          <option value="line">Líneas</option>
                          <option value="kpi">KPI</option>
                          <option value="relation">Relación entre campos</option>
                        </select>
                      </label>

                      {(viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie' || viewMode === 'kpi') && (
                        <label>
                          Métrica
                          <select value={metricMode} onChange={(event) => setMetricMode(event.target.value as MetricMode)}>
                            <option value="count">Conteo</option>
                            <option value="sum">Suma</option>
                            <option value="avg">Promedio</option>
                          </select>
                        </label>
                      )}

                      {needsCategory && (
                        <label>
                          Categoría (Eje X)
                          <select value={categoryField} onChange={(event) => setCategoryField(event.target.value)}>
                            {tableColumns.map((column) => (
                              <option key={column} value={column}>
                                {column}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {(viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie' || viewMode === 'kpi') && needsMetricField && (
                        <label>
                          Campo numérico
                          <select value={metricField} onChange={(event) => setMetricField(event.target.value)}>
                            <option value="">Selecciona campo...</option>
                            {numericColumns.map((column) => (
                              <option key={column} value={column}>
                                {column}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {viewMode === 'relation' && (
                        <label>
                          Campo origen
                          <select value={relationLeftField} onChange={(event) => setRelationLeftField(event.target.value)}>
                            <option value="">Selecciona campo...</option>
                            {tableColumns.map((column) => (
                              <option key={column} value={column}>
                                {column}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {viewMode === 'relation' && (
                        <label>
                          Campo relacionado
                          <select value={relationRightField} onChange={(event) => setRelationRightField(event.target.value)}>
                            <option value="">Selecciona campo...</option>
                            {tableColumns.map((column) => (
                              <option key={column} value={column}>
                                {column}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>

                    {viewMode === 'table' && (
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              {tableColumns.map((column) => (
                                <th key={column}>{column}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {currentDataset.records.map((record, index) => (
                              <tr key={`${index}-${String(record.Id ?? index)}`}>
                                {tableColumns.map((column) => (
                                  <td key={`${index}-${column}`}>{String(record[column] ?? '')}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {(viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie') && needsCategory && !categoryField && (
                      <p className="status">Selecciona un campo de categoría para graficar.</p>
                    )}

                    {(viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie') && needsMetricField && !metricField && (
                      <p className="status">Selecciona un campo numérico para calcular la métrica.</p>
                    )}

                    {(viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie') &&
                    (!needsMetricField || metricField) &&
                    categoryField &&
                    chartRows.length === 0 ? (
                      <p className="status">No hay datos numéricos válidos para la visualización seleccionada.</p>
                    ) : null}

                    {(viewMode === 'bar' || viewMode === 'line' || viewMode === 'pie') &&
                    (!needsMetricField || metricField) &&
                    categoryField &&
                    chartRows.length > 0 ? (
                      <div className="chart-wrap" ref={chartRef}>
                        {viewMode === 'bar' ? (
                          <ResponsiveContainer width="100%" height={340}>
                            <BarChart data={chartRows} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                              <CartesianGrid strokeDasharray="3 3" />
                              <XAxis dataKey="name" interval={0} angle={-18} textAnchor="end" height={70} />
                              <YAxis />
                              <Tooltip formatter={(value: number) => formatMetric(value)} />
                              <Legend />
                              <Bar dataKey="value" name="Valor" fill="#0f766e" radius={[6, 6, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        ) : null}

                        {viewMode === 'line' ? (
                          <ResponsiveContainer width="100%" height={340}>
                            <LineChart data={chartRows} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                              <CartesianGrid strokeDasharray="3 3" />
                              <XAxis dataKey="name" interval={0} angle={-18} textAnchor="end" height={70} />
                              <YAxis />
                              <Tooltip formatter={(value: number) => formatMetric(value)} />
                              <Legend />
                              <Line
                                type="monotone"
                                dataKey="value"
                                name="Valor"
                                stroke="#0ea5e9"
                                strokeWidth={3}
                                dot={{ r: 3 }}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        ) : null}

                        {viewMode === 'pie' ? (
                          <ResponsiveContainer width="100%" height={340}>
                            <PieChart>
                              <Tooltip formatter={(value: number) => formatMetric(value)} />
                              <Legend />
                              <Pie data={chartRows} dataKey="value" nameKey="name" outerRadius={118} innerRadius={44} label>
                                {chartRows.map((item, index) => (
                                  <Cell key={`${item.name}-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                                ))}
                              </Pie>
                            </PieChart>
                          </ResponsiveContainer>
                        ) : null}
                      </div>
                    ) : null}

                    {viewMode === 'relation' && (!relationLeftField || !relationRightField) ? (
                      <p className="status">Selecciona ambos campos para resaltar su relación.</p>
                    ) : null}

                    {viewMode === 'relation' && relationLeftField === relationRightField ? (
                      <p className="status">Selecciona dos campos diferentes para analizar la relación.</p>
                    ) : null}

                    {viewMode === 'relation' &&
                    relationLeftField &&
                    relationRightField &&
                    relationLeftField !== relationRightField &&
                    relationRows.length === 0 ? (
                      <p className="status">No se encontraron combinaciones con datos para esa relación.</p>
                    ) : null}

                    {viewMode === 'relation' &&
                    relationLeftField &&
                    relationRightField &&
                    relationLeftField !== relationRightField &&
                    relationRows.length > 0 ? (
                      <>
                        <div className="kpi-grid">
                          <article className="kpi-card">
                            <p>Combinaciones mostradas</p>
                            <strong>{relationRows.length}</strong>
                            <small>
                              {relationLeftField} vs {relationRightField}
                            </small>
                          </article>
                          <article className="kpi-card muted">
                            <p>Total registros considerados</p>
                            <strong>{currentDataset.records.length}</strong>
                            <small>Top 20 combinaciones por frecuencia</small>
                          </article>
                        </div>

                        <div className="chart-wrap" ref={chartRef}>
                          <ResponsiveContainer width="100%" height={360}>
                            <BarChart data={relationRows} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                              <CartesianGrid strokeDasharray="3 3" />
                              <XAxis dataKey="name" interval={0} angle={-18} textAnchor="end" height={86} />
                              <YAxis />
                              <Tooltip formatter={(value: number) => formatMetric(value)} />
                              <Legend />
                              <Bar dataKey="value" name="Registros por relación" fill="#0b4d96" radius={[6, 6, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </>
                    ) : null}

                    {viewMode === 'kpi' && needsMetricField && !metricField ? (
                      <p className="status">Selecciona un campo numérico para KPI.</p>
                    ) : null}

                    {viewMode === 'kpi' && (!needsMetricField || metricField) ? (
                      <div className="kpi-grid">
                        <article className="kpi-card">
                          <p>Valor KPI</p>
                          <strong>{kpiValue === null ? 'N/A' : formatMetric(kpiValue)}</strong>
                          <small>
                            {metricMode === 'count' ? 'Conteo de registros' : metricMode === 'sum' ? 'Suma' : 'Promedio'}
                            {metricField ? ` sobre ${metricField}` : ''}
                          </small>
                        </article>
                        <article className="kpi-card muted">
                          <p>Filas obtenidas</p>
                          <strong>{currentDataset.records.length}</strong>
                          <small>Límite aplicado: {limit}</small>
                        </article>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : null}
          </section>
        </>
      ) : (
        <section className="card">
          <h2>Sugerencias inteligentes</h2>
          <p className="status">
            Se generan con base en objetos relacionados (compartiendo más de una tabla o más de un objeto), y campos típicamente útiles para
            reportes ejecutivos.
          </p>

          <div className="toolbar">
            <button type="button" className="primary" onClick={handleLoadSuggestions} disabled={loadingSuggestions}>
              {loadingSuggestions ? 'Analizando...' : 'Generar sugerencias'}
            </button>
            {applyingSuggestion ? <span className="status">Aplicando sugerencia y generando reporte...</span> : null}
          </div>

          {suggestions.length === 0 && !loadingSuggestions ? (
            <p className="status">No hay sugerencias aún. Selecciona objetos en Constructor y vuelve aquí.</p>
          ) : null}

          {suggestions.length > 0 ? (
            <div className="suggestions-grid">
              {suggestions.map((suggestion, index) => (
                <article
                  key={`${suggestion.title}-${index}`}
                  className="suggestion-card clickable"
                  role="button"
                  tabIndex={0}
                  onClick={() => handleApplySuggestion(suggestion)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      handleApplySuggestion(suggestion);
                    }
                  }}
                >
                  <span className={`suggestion-tag ${suggestion.category ?? 'object-optimized'}`}>
                    {suggestion.category === 'lead-focus'
                      ? 'Lead Focus'
                      : suggestion.category === 'relation'
                        ? 'Relación'
                        : 'Optimizado'}
                  </span>
                  <h3>{suggestion.title}</h3>
                  <p>{suggestion.description}</p>
                  <p>
                    <strong>Objetos:</strong> {suggestion.objects.join(', ')}
                  </p>
                  <p>
                    <strong>Vista sugerida:</strong> {suggestion.recommendedView.toUpperCase()}
                  </p>
                  <p>
                    <strong>Campos sugeridos:</strong> {suggestion.recommendedFields.join(', ')}
                  </p>
                  <button
                    type="button"
                    className="primary"
                    onClick={(event) => {
                      event.stopPropagation();
                      handleApplySuggestion(suggestion);
                    }}
                    disabled={runningReport || applyingSuggestion}
                  >
                    {applyingSuggestion ? 'Aplicando...' : 'Usar sugerencia'}
                  </button>
                  <small>{suggestion.reason}</small>
                </article>
              ))}
            </div>
          ) : null}
        </section>
      )}
    </main>
  );
}
