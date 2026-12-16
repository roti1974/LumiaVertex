# Freight forwarding in HubSpot

- Contact and Company represent people and organizations. Confirm primary and secondary association roles. HubSpot Company may correspond to Salesforce Account.
- Deal represents a commercial opportunity. Map live properties for quote or booking reference, service mode, lane, shipment versus sourcing, dates, value/currency, owner, pipeline, stage, and loss reason. Confirm IDs and labels for each pipeline independently.
- Ticket represents customer service work. Check associations to the deal, company, contact, or shipment reference. Treat activities and line items as separate records so they do not inflate deal counts or sums.
- Capture original and latest traffic source separately, with source drill-downs when available. Agree whether the attribution grain is contact, deal, or booking before computing conversion.
- Verify shared CRM IDs or an explicit cross-reference for joins with Salesforce. Use a company-approved, unique normalized email match only where permitted. Check duplicate matches and unmatched records. Assign a source of truth per metric.
