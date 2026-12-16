import type { ToolInfo } from './types.js';

/** The read tools the AI will be able to use (phase 2). Fixed lists: nothing here can change data. */
export const HUBSPOT_TOOLS: ToolInfo[] = [
  { name: 'hubspot_search_contacts', description: 'Search contacts and read their properties', writeLike: false },
  { name: 'hubspot_search_companies', description: 'Search companies and read their properties', writeLike: false },
  { name: 'hubspot_search_deals', description: 'Search deals and read their properties and stages', writeLike: false },
  { name: 'hubspot_search_tickets', description: 'Search tickets and read their properties and stages', writeLike: false },
  { name: 'hubspot_get_properties', description: 'List the properties (fields) of an object', writeLike: false },
  { name: 'hubspot_get_pipelines', description: 'List deal and ticket pipelines and their stages', writeLike: false },
  { name: 'hubspot_get_associations', description: 'Read links between records (for example deal to company)', writeLike: false },
];

export const SALESFORCE_TOOLS: ToolInfo[] = [
  { name: 'salesforce_soql_query', description: 'Run a read-only SOQL query (SELECT only)', writeLike: false },
  { name: 'salesforce_describe_object', description: 'Describe an object and its fields', writeLike: false },
  { name: 'salesforce_list_objects', description: 'List the objects in the org', writeLike: false },
];
