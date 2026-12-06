-- Remove Stanza Living, failed test scans, and pre-polish duplicate scans by explicit ID.
delete from public.property_scans
where id in (
  '3efa483b-6f9f-4bbf-abff-a0a9bab51328',
  'fb93cdd9-673c-4fb6-802a-84c452aad036',
  '1f5eb90e-bc58-417d-9ddd-fcc4aa92ce8f',
  '66c57136-639e-4cba-aa18-da1d7947327c',
  '81f95d38-af67-4411-99d3-963a29d07cd6',
  '3e2e2e9b-e060-4eb1-88aa-131c5de8e4d1',
  '1186199d-a300-4ea7-90fb-a6d30b0ee9b4'
);
