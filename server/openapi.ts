// OpenAPI 3.1 description of the Lobeworks API, served at /v1/openapi.json.
import { TOOLS } from '../src/tools/registry.js';

const err = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };

export function openapi(version: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Lobeworks API',
      version,
      description:
        'The Lobeworks radio-frequency engine behind an HTTP API: run any of the sixteen tools headless, optimise Yagi antennas with a longer search than a browser allows, and submit designs to a leaderboard that re-scores them with the moment-method solver. Free-tier server: the first call after a quiet spell can take up to a minute while it wakes.',
      license: { name: 'MIT' },
    },
    servers: [{ url: 'https://lobeworks-api.onrender.com' }],
    paths: {
      '/healthz': { get: { summary: 'Liveness check', responses: { '200': { description: 'Up', content: { 'application/json': { schema: { type: 'object', properties: { status: { const: 'ok' }, version: { type: 'string' }, uptimeS: { type: 'integer' }, jobsRunning: { type: 'integer' } } } } } } } } },
      '/v1/openapi.json': { get: { summary: 'This document', responses: { '200': { description: 'OpenAPI document' } } } },
      '/v1/tools': { get: { summary: 'List the tools and their input fields (with bounds)', responses: { '200': { description: 'Tool catalogue' } } } },
      '/v1/tools/{id}/run': {
        post: {
          summary: 'Run one tool with the given inputs',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', enum: TOOLS.map((t) => t.id) } }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', description: 'Input values keyed by field; omitted fields take their defaults. Bounds are listed by /v1/tools.' } } } },
          responses: { '200': { description: 'Result: metrics, worked steps, charts, tables, warnings, outputs, data' }, '400': err, '404': err, '413': err, '415': err, '422': err, '429': err, '503': err, '504': err },
        },
      },
      '/v1/yagi/optimise': {
        post: {
          summary: 'Optimise a Yagi–Uda antenna by differential evolution (up to 25 s of search)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    freq: { type: 'number', minimum: 30, maximum: 3000 },
                    elements: { type: 'integer', minimum: 3, maximum: 8 },
                    boomMax: { type: 'number', minimum: 0.02, maximum: 40 },
                    radius: { type: 'number', minimum: 0.2, maximum: 20 },
                    z0: { type: 'number', minimum: 10, maximum: 300 },
                    goal: { enum: ['gain', 'balanced', 'fb'] },
                    budget: { type: 'number', minimum: 1, maximum: 25 },
                    seed: { type: 'integer', minimum: 1, maximum: 9999 },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          responses: { '200': { description: 'Optimised design with pattern' }, '400': err, '429': err, '503': err, '504': err },
        },
      },
      '/v1/leaderboard': {
        get: { summary: 'The pocket-beam challenge board', responses: { '200': { description: 'Challenge rules and top entries' } } },
        post: {
          summary: 'Submit a three-element 2 m Yagi; the server scores it',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'lengths', 'positions'],
                  properties: {
                    name: { type: 'string', pattern: '^[A-Za-z0-9 _.-]{2,24}$' },
                    lengths: { type: 'array', items: { type: 'number', minimum: 0.6, maximum: 1.3 }, minItems: 3, maxItems: 3 },
                    positions: { type: 'array', items: { type: 'number', minimum: 0, maximum: 0.9 }, minItems: 3, maxItems: 3 },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          responses: { '200': { description: 'Scored but not placed (reason given)' }, '201': { description: 'Placed on the board' }, '400': err, '429': err },
        },
      },
    },
    components: { schemas: { Error: { type: 'object', properties: { error: { type: 'string' }, details: { type: 'array', items: { type: 'string' } } }, required: ['error'] } } },
  };
}
