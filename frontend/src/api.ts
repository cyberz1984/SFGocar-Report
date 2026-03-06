import type {
  LegacyRunReportResponse,
  ReportSuggestion,
  RunReportRequest,
  RunReportResponse,
  SalesforceField,
  SalesforceObject
} from './types';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4001';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: {
      'Content-Type': 'application/json'
    },
    ...init
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message = body?.message ?? `Error en solicitud (${response.status})`;
    throw new Error(message);
  }

  return body as T;
}

export async function fetchObjects(): Promise<SalesforceObject[]> {
  const response = await request<{ objects: SalesforceObject[] }>('/api/salesforce/objects');
  return response.objects;
}

export async function fetchFields(objectName: string): Promise<SalesforceField[]> {
  const response = await request<{ fields: SalesforceField[] }>(
    `/api/salesforce/objects/${encodeURIComponent(objectName)}/fields`
  );

  return response.fields;
}

export async function runReport(payload: RunReportRequest): Promise<RunReportResponse> {
  const response = await request<RunReportResponse | LegacyRunReportResponse>('/api/reports/run', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

  if ('datasets' in response) {
    return response;
  }

  return {
    generatedAt: new Date().toISOString(),
    datasetCount: 1,
    datasets: [
      {
        datasetId: payload.datasets[0]?.datasetId ?? payload.datasets[0]?.objectName ?? 'dataset-1',
        name: payload.datasets[0]?.name ?? payload.datasets[0]?.objectName ?? 'Reporte',
        objectName: payload.datasets[0]?.objectName ?? 'Reporte',
        soql: response.soql,
        totalSize: response.totalSize,
        done: response.done,
        records: response.records
      }
    ]
  };
}

export async function fetchReportSuggestions(objectNames: string[]): Promise<ReportSuggestion[]> {
  const response = await request<{ suggestions: ReportSuggestion[] }>('/api/reports/suggestions', {
    method: 'POST',
    body: JSON.stringify({ objectNames })
  });

  return response.suggestions;
}
