// Card field values and labels shared by the board views, the drawer and the console editor.

export const STATUSES = [
  ['idea', 'Idea'],
  ['assessing', 'Assessing'],
  ['planned', 'Planned'],
  ['in_progress', 'In progress'],
  ['live', 'Live'],
  ['parked', 'Parked'],
];
export const PRIORITIES = [
  ['high', 'High'],
  ['medium', 'Medium'],
  ['low', 'Low'],
];
export const STAGE_ORDER = [
  'Marketing',
  'Sales',
  'Quote',
  'Pre-shipping',
  'Support and tracking',
  'Fulfilment',
  'Trucking',
  'Customs release',
];
export const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
export const statusLabel = (s) => (STATUSES.find(([k]) => k === s) || [s, s])[1];
export const priorityLabel = (p) => (PRIORITIES.find(([k]) => k === p) || [p, p])[1];
