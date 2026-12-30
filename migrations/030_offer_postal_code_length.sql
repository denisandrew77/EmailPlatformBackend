begin;

-- Postal codes remain text, preserving leading zeros and allowing letters.
-- Existing two-digit values remain valid.
alter table public."Offers"
    drop constraint if exists "Offers_postalCode_check";
alter table public."Offers"
    add constraint "Offers_postalCode_check"
    check ("postalCode" = btrim("postalCode") and char_length("postalCode") between 2 and 6);

notify pgrst, 'reload schema';
commit;
