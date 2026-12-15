begin;

alter table public.practice_records
  drop constraint practice_records_record_key_check,
  add constraint practice_records_record_key_check
    check (record_key ~ '^(answer|draft|favorite):[0-9]{1,32}$'),
  add constraint practice_records_favorite_payload_check
    check (record_key not like 'favorite:%'
      or coalesce(jsonb_typeof(payload -> 'saved'), '') = 'boolean');

commit;
