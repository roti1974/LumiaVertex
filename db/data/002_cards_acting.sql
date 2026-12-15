-- Cards created during a "log in as" session record which super admin acted.
alter table cards add column acting_super_admin_id uuid;
