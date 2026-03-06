import type { FastifyInstance } from 'fastify';
import { getSalesforceConnection } from './salesforce.client.js';

export async function salesforceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/objects', async (_, reply) => {
    try {
      const conn = await getSalesforceConnection();
      const result = await conn.describeGlobal();

      return {
        objects: result.sobjects
          .filter((item) => item.queryable)
          .map((item) => ({
            name: item.name,
            label: item.label,
            custom: item.custom
          }))
          .sort((a, b) => a.label.localeCompare(b.label))
      };
    } catch (error) {
      app.log.error(error);
      return reply.status(500).send({ message: 'No se pudieron cargar los objetos de Salesforce.' });
    }
  });

  app.get<{ Params: { objectName: string } }>('/objects/:objectName/fields', async (request, reply) => {
    try {
      const conn = await getSalesforceConnection();
      const describe = await conn.sobject(request.params.objectName).describe();

      return {
        objectName: describe.name,
        label: describe.label,
        fields: describe.fields
          .map((field) => ({
            name: field.name,
            label: field.label,
            type: field.type,
            nillable: field.nillable,
            filterable: field.filterable,
            relationshipName: field.relationshipName ?? null,
            referenceTo: Array.isArray(field.referenceTo) ? field.referenceTo : []
          }))
          .sort((a, b) => a.label.localeCompare(b.label))
      };
    } catch (error) {
      app.log.error(error);
      return reply.status(500).send({ message: 'No se pudieron cargar los campos del objeto.' });
    }
  });
}
