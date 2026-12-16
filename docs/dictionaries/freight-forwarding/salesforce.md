# Freight forwarding in Salesforce

- Account and Contact represent organizations and people. Confirm the customer role and link through the live Account relationship.
- Opportunity represents a commercial pursuit. Confirm whether one row represents an inquiry, quote, shipment, booking, or another unit. Map the live equivalents for account, owner, search or quote reference, mode (FCL, LCL, air), origin, destination, cargo category, quantity and unit, stage, loss reason, dates, and amount/currency. Treat cargo category and transport mode as different dimensions.
- Case and EmailMessage can represent service issues and communications. Verify how the account or shipment reference is stored and exclude message bodies from routine analysis.
- Look for company-specific entities for search details, rate options, confirmed bookings, shipment milestones, owner assignment, and surveys. Treat rate options as one-to-many until verified. Confirm how booking acceptance and milestone completion are represented.
- Validate Opportunity–Account, Opportunity–Owner, quote–rate option, booking–shipment, and shipment–milestone joins and cardinality. Check whether business line is single- or multi-select.
