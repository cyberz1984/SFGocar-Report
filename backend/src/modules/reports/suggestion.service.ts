import { getSalesforceConnection } from '../salesforce/salesforce.client.js';

const COMMON_FIELDS = [
  'Name',
  'Status',
  'StageName',
  'Type',
  'Amount',
  'CloseDate',
  'CreatedDate',
  'LastModifiedDate',
  'OwnerId',
  'AccountId'
];

const LEAD_KEYWORDS = ['lead', 'prospect', 'prospecto', 'referido'];

const TARGET_OBJECT_GROUPS = [
  { key: 'opportunity', keywords: ['opportunity', 'oportunidad'] },
  { key: 'agency', keywords: ['agencia', 'agency', 'dealer', 'sucursal', 'branch'] },
  { key: 'account', keywords: ['account', 'cuenta'] },
  { key: 'contact', keywords: ['contact', 'contacto'] },
  { key: 'campaign', keywords: ['campaign', 'campana', 'campaña'] }
] as const;

const RELATION_PRIORITY_KEYWORDS = [
  'opportunity',
  'oportunidad',
  'account',
  'cuenta',
  'contact',
  'campaign',
  'agencia',
  'agency',
  'dealer',
  'branch',
  'sucursal',
  'prospect',
  'lead'
];

type SuggestedView = 'table' | 'bar' | 'line' | 'pie' | 'kpi' | 'relation';

type ReportSuggestion = {
  title: string;
  description: string;
  objects: string[];
  recommendedView: SuggestedView;
  recommendedFields: string[];
  reason: string;
  category: 'relation' | 'lead-focus' | 'object-optimized';
};

type FieldMeta = {
  name: string;
  type: string;
  referenceTo?: readonly string[];
};

type ObjectDescribe = {
  name: string;
  label: string;
  fields: FieldMeta[];
};

type GlobalObjectMeta = {
  name: string;
  label: string;
  queryable: boolean;
};

function normalize(value: string): string {
  return value.toLowerCase();
}

function includesAny(text: string, keywords: string[]): boolean {
  const lower = normalize(text);
  return keywords.some((keyword) => lower.includes(normalize(keyword)));
}

function isLeadLike(objectName: string, objectLabel: string): boolean {
  return includesAny(`${objectName} ${objectLabel}`, LEAD_KEYWORDS);
}

function objectMatchesKeywords(meta: GlobalObjectMeta, keywords: string[]): boolean {
  return includesAny(`${meta.name} ${meta.label}`, keywords);
}

function pickFields(describe: ObjectDescribe): string[] {
  const fieldNames = new Set(describe.fields.map((field) => field.name));
  const selected: string[] = [];

  for (const candidate of COMMON_FIELDS) {
    if (fieldNames.has(candidate)) {
      selected.push(candidate);
    }
  }

  if (selected.length < 5) {
    for (const field of describe.fields) {
      if (selected.length >= 5) {
        break;
      }

      if (field.type === 'string' || field.type === 'picklist' || field.type === 'date' || field.type === 'datetime') {
        if (!selected.includes(field.name)) {
          selected.push(field.name);
        }
      }
    }
  }

  return selected;
}

function detectRecommendedView(describe: ObjectDescribe): { view: SuggestedView; reason: string } {
  const hasDate = describe.fields.some((field) => field.type === 'date' || field.type === 'datetime');
  const hasNumeric = describe.fields.some((field) =>
    ['currency', 'double', 'int', 'percent'].includes(String(field.type))
  );
  const hasCategory = describe.fields.some((field) => ['picklist', 'string'].includes(String(field.type)));

  if (hasDate && hasNumeric) {
    return {
      view: 'line',
      reason: 'Tiene campos de fecha y numéricos; una serie temporal facilita leer tendencia.'
    };
  }

  if (hasNumeric && hasCategory) {
    return {
      view: 'bar',
      reason: 'Tiene métricas y categorías; barras permite comparar segmentos de forma directa.'
    };
  }

  if (hasNumeric) {
    return {
      view: 'kpi',
      reason: 'Tiene métricas numéricas; KPI permite seguimiento ejecutivo rápido.'
    };
  }

  return {
    view: 'table',
    reason: 'Predomina dato descriptivo; tabla conserva detalle por registro.'
  };
}

async function describeObjects(
  conn: Awaited<ReturnType<typeof getSalesforceConnection>>,
  objectNames: string[]
): Promise<ObjectDescribe[]> {
  const describes: ObjectDescribe[] = [];

  for (const objectName of objectNames) {
    const describe = await conn.sobject(objectName).describe();
    describes.push({
      name: describe.name,
      label: describe.label,
      fields: describe.fields
    });
  }

  return describes;
}

function addSuggestion(
  list: ReportSuggestion[],
  dedupe: Set<string>,
  suggestion: ReportSuggestion
): void {
  const key = `${suggestion.title}::${[...suggestion.objects].sort().join('|')}`;

  if (dedupe.has(key)) {
    return;
  }

  dedupe.add(key);
  list.push(suggestion);
}

function hasField(describe: ObjectDescribe, fieldName: string): boolean {
  return describe.fields.some((field) => field.name === fieldName);
}

function pickFirstAvailable(describe: ObjectDescribe, candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (hasField(describe, candidate)) {
      return candidate;
    }
  }

  return null;
}

function buildInternalRelationSuggestions(
  describes: ObjectDescribe[],
  selectedObjects: Set<string>,
  globalMap: Map<string, GlobalObjectMeta>
): ReportSuggestion[] {
  const suggestions: ReportSuggestion[] = [];
  const dedupe = new Set<string>();

  for (const source of describes) {
    for (const field of source.fields) {
      if (!field.referenceTo || field.referenceTo.length === 0) {
        continue;
      }

      for (const target of field.referenceTo) {
        if (!selectedObjects.has(target)) {
          continue;
        }

        const targetMeta = globalMap.get(target);
        const targetLabel = targetMeta?.label ?? target;

        addSuggestion(suggestions, dedupe, {
          title: `Cruce ${source.name} -> ${target}`,
          description: `Cruza ${source.label} con ${targetLabel} usando ${field.name}.`,
          objects: [source.name, target],
          recommendedView: 'relation',
          recommendedFields: [field.name, 'Name', 'CreatedDate'],
          reason: 'Existe relación lookup directa entre objetos seleccionados.',
          category: 'relation'
        });
      }
    }
  }

  return suggestions;
}

function buildExternalRelationSuggestions(
  describes: ObjectDescribe[],
  selectedObjects: Set<string>,
  globalMap: Map<string, GlobalObjectMeta>
): ReportSuggestion[] {
  const suggestions: ReportSuggestion[] = [];
  const dedupe = new Set<string>();

  for (const source of describes) {
    for (const field of source.fields) {
      if (!field.referenceTo || field.referenceTo.length === 0) {
        continue;
      }

      for (const target of field.referenceTo) {
        if (selectedObjects.has(target)) {
          continue;
        }

        const targetMeta = globalMap.get(target);
        if (!targetMeta || !targetMeta.queryable) {
          continue;
        }

        if (!objectMatchesKeywords(targetMeta, RELATION_PRIORITY_KEYWORDS) && !includesAny(field.name, RELATION_PRIORITY_KEYWORDS)) {
          continue;
        }

        addSuggestion(suggestions, dedupe, {
          title: `Agregar ${targetMeta.label} al reporte de ${source.label}`,
          description: `Se detectó relación externa por ${field.name}. Conviene analizar ambos objetos juntos.`,
          objects: [source.name, targetMeta.name],
          recommendedView: 'relation',
          recommendedFields: [field.name, 'Name', 'CreatedDate'],
          reason: 'La relación lookup sugiere un cruce útil aunque el objeto no esté seleccionado aún.',
          category: 'relation'
        });
      }
    }
  }

  return suggestions.slice(0, 14);
}

function buildLeadFocusedSuggestions(
  describes: ObjectDescribe[],
  globalObjects: GlobalObjectMeta[]
): ReportSuggestion[] {
  const suggestions: ReportSuggestion[] = [];
  const dedupe = new Set<string>();

  const leadDescribe = describes.find((item) => isLeadLike(item.name, item.label));
  if (!leadDescribe) {
    return [];
  }

  const statusField = pickFirstAvailable(leadDescribe, ['Status', 'LeadStatus', 'Status__c']);
  const sourceField = pickFirstAvailable(leadDescribe, ['LeadSource', 'Source', 'Origen__c', 'Canal__c']);
  const createdField = pickFirstAvailable(leadDescribe, ['CreatedDate', 'FechaAlta__c', 'Date__c']);
  const ownerField = pickFirstAvailable(leadDescribe, ['OwnerId', 'Agent__c', 'Agente__c']);
  const companyField = pickFirstAvailable(leadDescribe, ['Company', 'AccountId', 'Cuenta__c']);
  const ratingField = pickFirstAvailable(leadDescribe, ['Rating', 'LeadRating', 'Calificacion__c', 'Score__c']);
  const convertedFlagField = pickFirstAvailable(leadDescribe, ['IsConverted', 'ConvertedDate', 'ConvertedOpportunityId']);

  const baseFields = [statusField, sourceField, createdField, ownerField, companyField].filter(
    (field): field is string => Boolean(field)
  );

  const targetObjects = new Map<string, GlobalObjectMeta>();
  for (const group of TARGET_OBJECT_GROUPS) {
    const found = globalObjects.find((item) => objectMatchesKeywords(item, [...group.keywords]));
    if (found) {
      targetObjects.set(group.key, found);
    }
  }

  addSuggestion(suggestions, dedupe, {
    title: 'Embudo Lead / Prospecto por estatus',
    description: `Analiza el avance de ${leadDescribe.label} por estatus y origen.`,
    objects: [leadDescribe.name],
    recommendedView: 'bar',
    recommendedFields: [statusField, sourceField, createdField, ownerField].filter((field): field is string => Boolean(field)),
    reason: 'Lead/Prospect suele requerir monitoreo de conversión por etapa y canal.',
    category: 'lead-focus'
  });

  addSuggestion(suggestions, dedupe, {
    title: 'Tendencia temporal de prospectos',
    description: `Visualiza crecimiento de ${leadDescribe.label} por fecha de creación.`,
    objects: [leadDescribe.name],
    recommendedView: 'line',
    recommendedFields: [createdField, statusField, sourceField].filter((field): field is string => Boolean(field)),
    reason: 'Permite identificar picos y temporadas de captación.',
    category: 'lead-focus'
  });

  addSuggestion(suggestions, dedupe, {
    title: 'Mix de canales de captación',
    description: `Compara el volumen de ${leadDescribe.label} por canal de origen y estatus.`,
    objects: [leadDescribe.name],
    recommendedView: 'pie',
    recommendedFields: [sourceField, statusField, createdField].filter((field): field is string => Boolean(field)),
    reason: 'Una lectura rápida del canal dominante ayuda a priorizar inversión comercial.',
    category: 'lead-focus'
  });

  if (convertedFlagField) {
    addSuggestion(suggestions, dedupe, {
      title: 'KPI de conversión de prospectos',
      description: `Mide conversión y volumen de ${leadDescribe.label} con un indicador ejecutivo.`,
      objects: [leadDescribe.name],
      recommendedView: 'kpi',
      recommendedFields: [convertedFlagField, createdField, statusField].filter((field): field is string => Boolean(field)),
      reason: 'La conversión es el KPI principal para validar calidad de captación.',
      category: 'lead-focus'
    });
  }

  if (ratingField) {
    addSuggestion(suggestions, dedupe, {
      title: 'Calidad del prospecto por score/rating',
      description: `Segmenta ${leadDescribe.label} por score de calidad y estado actual.`,
      objects: [leadDescribe.name],
      recommendedView: 'bar',
      recommendedFields: [ratingField, statusField, sourceField].filter((field): field is string => Boolean(field)),
      reason: 'Permite alinear prioridades de seguimiento según potencial de cierre.',
      category: 'lead-focus'
    });
  }

  for (const [groupKey, targetObject] of targetObjects.entries()) {
    const targetLabel = targetObject.label ?? targetObject.name;
    const groupFields = [statusField, sourceField, createdField, ownerField, companyField].filter(
      (field): field is string => Boolean(field)
    );

    addSuggestion(suggestions, dedupe, {
      title: `${leadDescribe.label} vs ${targetLabel}`,
      description: `Cruza ${leadDescribe.label} con ${targetLabel} para analizar desempeño comercial.`,
      objects: [leadDescribe.name, targetObject.name],
      recommendedView: 'relation',
      recommendedFields: groupFields,
      reason: 'Cruzar prospectos con objetos comerciales relacionados facilita detectar cuellos de botella.',
      category: 'lead-focus'
    });

    addSuggestion(suggestions, dedupe, {
      title: `Detalle operativo ${leadDescribe.label} + ${targetLabel}`,
      description: `Reporte detallado para seguimiento diario entre ${leadDescribe.label} y ${targetLabel}.`,
      objects: [leadDescribe.name, targetObject.name],
      recommendedView: 'table',
      recommendedFields: [...baseFields.slice(0, 4), 'Name'],
      reason: 'La vista tabular facilita auditoría y seguimiento de casos específicos.',
      category: 'lead-focus'
    });

    if (groupKey === 'opportunity' && targetObjects.has('agency')) {
      const agency = targetObjects.get('agency')!;
      addSuggestion(suggestions, dedupe, {
        title: `Triangulación ${leadDescribe.label} + ${targetLabel} + ${agency.label}`,
        description: `Relaciona captación, avance comercial y desempeño por agencia en un solo reporte.`,
        objects: [leadDescribe.name, targetObject.name, agency.name],
        recommendedView: 'relation',
        recommendedFields: [statusField, sourceField, ownerField, createdField].filter(
          (field): field is string => Boolean(field)
        ),
        reason: 'Vista multi-objeto ideal para entender conversión por canal y por plaza.',
        category: 'lead-focus'
      });
    }
  }

  const lookupCandidates = leadDescribe.fields
    .filter((field) => Array.isArray(field.referenceTo) && field.referenceTo.length > 0)
    .filter((field) => includesAny(field.name, RELATION_PRIORITY_KEYWORDS) || field.referenceTo!.length === 1)
    .slice(0, 10);

  for (const lookupField of lookupCandidates) {
    for (const target of lookupField.referenceTo ?? []) {
      const targetMeta = globalObjects.find((item) => item.name === target && item.queryable);
      if (!targetMeta) {
        continue;
      }

      addSuggestion(suggestions, dedupe, {
        title: `Cruce por lookup ${lookupField.name} (${targetMeta.label})`,
        description: `Aprovecha el lookup ${lookupField.name} para enriquecer el análisis de ${leadDescribe.label}.`,
        objects: [leadDescribe.name, targetMeta.name],
        recommendedView: 'relation',
        recommendedFields: [lookupField.name, statusField, createdField, sourceField].filter(
          (field): field is string => Boolean(field)
        ),
        reason: 'El lookup expone una relación directa de negocio útil para segmentar conversiones.',
        category: 'lead-focus'
      });
    }
  }

  return suggestions.slice(0, 28);
}

function buildObjectOptimizedSuggestions(describes: ObjectDescribe[]): ReportSuggestion[] {
  return describes.map((describe) => {
    const view = detectRecommendedView(describe);

    return {
      title: `Reporte recomendado para ${describe.label}`,
      description: `Vista sugerida: ${view.view.toUpperCase()} con campos clave del objeto.`,
      objects: [describe.name],
      recommendedView: view.view,
      recommendedFields: pickFields(describe),
      reason: view.reason,
      category: 'object-optimized'
    } satisfies ReportSuggestion;
  });
}

export async function generateSuggestions(objectNames: string[]): Promise<ReportSuggestion[]> {
  const uniqueObjects = [...new Set(objectNames)].filter(Boolean);

  if (uniqueObjects.length === 0) {
    return [];
  }

  const conn = await getSalesforceConnection();
  const globalDescribe = await conn.describeGlobal();

  const globalObjects = globalDescribe.sobjects
    .filter((item) => item.queryable)
    .map((item) => ({
      name: item.name,
      label: item.label,
      queryable: item.queryable
    }));

  const globalMap = new Map(globalObjects.map((item) => [item.name, item]));
  const selectedObjects = uniqueObjects.filter((name) => globalMap.has(name));

  if (selectedObjects.length === 0) {
    return [];
  }

  const describes = await describeObjects(conn, selectedObjects);
  const selectedSet = new Set(selectedObjects);

  const internalRelations = buildInternalRelationSuggestions(describes, selectedSet, globalMap);
  const externalRelations = buildExternalRelationSuggestions(describes, selectedSet, globalMap);
  const leadFocused = buildLeadFocusedSuggestions(describes, globalObjects);
  const objectOptimized = buildObjectOptimizedSuggestions(describes);

  return [...leadFocused, ...internalRelations, ...externalRelations, ...objectOptimized].slice(0, 48);
}
