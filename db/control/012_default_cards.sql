-- Default card set (design section 11): owned by the super admin, snapshotted into each new company at creation.
-- The console never touches company data: the snapshot stays here and the app copies it into the company's
-- data database the first time that company's board is opened.

create table default_cards (
  id uuid primary key default gen_random_uuid(),
  position integer not null,
  fields jsonb not null check (jsonb_typeof(fields) = 'object'),
  updated_at timestamptz not null default now()
);

create table company_card_seed (
  company_id uuid primary key references companies (id),
  cards jsonb not null check (jsonb_typeof(cards) = 'array'),
  created_at timestamptz not null default now()
);

grant select, insert, update, delete on default_cards to console_role;
grant insert on company_card_seed to console_role;
grant select on default_cards to app_control;
grant select, insert on company_card_seed to app_control;

-- First default set: generic supply-chain sample cards, written fresh. No company names, case numbers or figures.
insert into default_cards (position, fields) values
(1, jsonb_build_object(
  'title', 'Quote turnaround',
  'lane', 'Sales and quoting', 'stage', 'Quote', 'status', 'idea', 'priority', 'high',
  'what', 'Draft freight quotes automatically from the request details, rates on file and past similar quotes, for a person to check and send.',
  'examples', 'An assistant reads an emailed quote request, fills in origin, destination, cargo and dates, and proposes a price from current rate sheets.',
  'kpis', 'Time from request to quote sent; share of quotes won; quotes handled per person per day.')),
(2, jsonb_build_object(
  'title', 'Shipping document checks',
  'lane', 'Operations', 'stage', 'Pre-shipping', 'status', 'idea', 'priority', 'high',
  'what', 'Check commercial invoices, packing lists and bills of lading against the booking before cargo moves, and flag mismatches.',
  'examples', 'Compare weights, piece counts, consignee and HS codes across documents and highlight any field that disagrees.',
  'kpis', 'Documents with errors found before departure; amendment fees; hours spent on manual checks.')),
(3, jsonb_build_object(
  'title', 'Proactive shipment status updates',
  'lane', 'Customer service', 'stage', 'Support and tracking', 'status', 'idea', 'priority', 'medium',
  'what', 'Send customers clear status updates at each milestone so they do not need to ask where their shipment is.',
  'examples', 'When a vessel departs or a container is gated out, send a short update with the next expected milestone.',
  'kpis', 'Where-is-my-shipment enquiries per shipment; customer satisfaction score.')),
(4, jsonb_build_object(
  'title', 'Exception alerts',
  'lane', 'Operations', 'stage', 'Support and tracking', 'status', 'idea', 'priority', 'high',
  'what', 'Spot shipments that are drifting from plan (missed cut-offs, long dwell, rolled bookings) and alert the right person early.',
  'examples', 'A daily list of shipments whose latest milestone is later than planned, ranked by customer impact.',
  'kpis', 'Exceptions caught before the customer notices; average delay per exception.')),
(5, jsonb_build_object(
  'title', 'Customs paperwork readiness',
  'lane', 'Compliance', 'stage', 'Customs release', 'status', 'idea', 'priority', 'medium',
  'what', 'Check ahead of arrival that every document and data field customs will need is present and consistent.',
  'examples', 'Before arrival, list shipments missing a certificate of origin or with an invoice value that does not match the declaration draft.',
  'kpis', 'Shipments held at customs; average customs release time; storage and demurrage charges.')),
(6, jsonb_build_object(
  'title', 'Carrier rate comparison',
  'lane', 'Procurement', 'stage', 'Quote', 'status', 'idea', 'priority', 'medium',
  'what', 'Compare carrier rates, transit times and reliability for a lane so the team can choose the best option quickly.',
  'examples', 'For a requested lane, show the three best carrier options with price, transit time and recent on-time record.',
  'kpis', 'Margin per shipment; time spent sourcing rates.')),
(7, jsonb_build_object(
  'title', 'Lead follow-up',
  'lane', 'Sales and quoting', 'stage', 'Sales', 'status', 'idea', 'priority', 'medium',
  'what', 'Make sure every new lead gets a timely, relevant first reply and follow-up, and none go cold unnoticed.',
  'examples', 'Draft a first reply based on the lead''s industry and stated lanes; remind the owner when a lead has had no contact for a set number of days.',
  'kpis', 'Time to first reply; leads with no follow-up; lead to customer conversion.')),
(8, jsonb_build_object(
  'title', 'Support ticket triage',
  'lane', 'Customer service', 'stage', 'Support and tracking', 'status', 'idea', 'priority', 'medium',
  'what', 'Sort incoming support requests by topic and urgency, attach the shipment they refer to, and route them to the right team.',
  'examples', 'An email asking about a delayed delivery is tagged as a tracking question, linked to its shipment and sent to operations.',
  'kpis', 'Time to first response; tickets reassigned between teams; resolution time.')),
(9, jsonb_build_object(
  'title', 'Invoice matching',
  'lane', 'Finance', 'stage', 'Fulfilment', 'status', 'idea', 'priority', 'medium',
  'what', 'Match carrier and supplier invoices to the agreed rates and shipments, and flag differences before payment.',
  'examples', 'An invoice line for a surcharge that was not on the quote is flagged with the original quote attached.',
  'kpis', 'Overcharges recovered; invoices matched without manual work; days to close the month.')),
(10, jsonb_build_object(
  'title', 'Delay prediction',
  'lane', 'Operations', 'stage', 'Trucking', 'status', 'idea', 'priority', 'low',
  'what', 'Estimate which shipments are likely to arrive late, using past transit times, lane and carrier history.',
  'examples', 'Each morning, list deliveries with a high chance of missing their delivery window so the team can re-plan trucking.',
  'kpis', 'On-time delivery rate; prediction accuracy; re-delivery costs.')),
(11, jsonb_build_object(
  'title', 'Booking data entry',
  'lane', 'Operations', 'stage', 'Pre-shipping', 'status', 'idea', 'priority', 'high',
  'what', 'Turn booking requests that arrive by email or PDF into structured bookings without retyping.',
  'examples', 'Extract shipper, consignee, cargo details and dates from a booking email and pre-fill the booking for review.',
  'kpis', 'Minutes per booking; data entry errors; bookings handled per person per day.')),
(12, jsonb_build_object(
  'title', 'Customer onboarding',
  'lane', 'Sales and quoting', 'stage', 'Marketing', 'status', 'idea', 'priority', 'low',
  'what', 'Guide new customers through account setup, required documents and first booking with fewer back-and-forth emails.',
  'examples', 'A checklist that tracks which onboarding documents are still missing and sends a friendly reminder.',
  'kpis', 'Days from signed agreement to first shipment; onboarding emails per customer.'));
