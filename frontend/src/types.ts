export type SalesforceObject = {
  name: string;
  label: string;
  custom: boolean;
};

export type SalesforceField = {
  name: string;
  label: string;
  type: string;
  nillable: boolean;
  filterable: boolean;
  relationshipName: string | null;
  referenceTo: string[];
};

export type FilterOperator =
  | '='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'LIKE'
  | 'IN'
  | 'NOT IN'
  | 'CONTAINS'
  | 'STARTS_WITH'
  | 'ENDS_WITH'
  | 'IS NULL'
  | 'IS NOT NULL';

export type ReportFilter = {
  id: string;
  field: string;
  operator: FilterOperator;
  logicalOperator: 'AND' | 'OR';
  openParen: number;
  closeParen: number;
  value: string;
};

export type ReportDatasetRequest = {
  datasetId?: string;
  name?: string;
  objectName: string;
  fields: string[];
  filters: Array<{
    field: string;
    operator: FilterOperator;
    logicalOperator?: 'AND' | 'OR';
    openParen?: number;
    closeParen?: number;
    value?: string | number | boolean | Array<string | number | boolean>;
  }>;
  limit: number;
  orderBy?: {
    field: string;
    direction: 'ASC' | 'DESC';
  };
};

export type RunReportRequest = {
  datasets: ReportDatasetRequest[];
};

export type ReportDatasetResult = {
  datasetId: string;
  name: string;
  objectName: string;
  soql: string;
  totalSize: number;
  done: boolean;
  records: Array<Record<string, unknown>>;
};

export type RunReportResponse = {
  generatedAt: string;
  datasetCount: number;
  datasets: ReportDatasetResult[];
};

export type LegacyRunReportResponse = {
  soql: string;
  totalSize: number;
  done: boolean;
  records: Array<Record<string, unknown>>;
};

export type ReportSuggestion = {
  title: string;
  description: string;
  objects: string[];
  recommendedView: 'table' | 'bar' | 'line' | 'pie' | 'kpi' | 'relation';
  recommendedFields: string[];
  reason: string;
  category?: 'relation' | 'lead-focus' | 'object-optimized';
};

export type SavedTemplate = {
  name: string;
  objectName: string;
  additionalObjects: string[];
  selectedFields: string[];
  filters: ReportFilter[];
  limit: number;
  orderBy?: {
    field: string;
    direction: 'ASC' | 'DESC';
  };
};
