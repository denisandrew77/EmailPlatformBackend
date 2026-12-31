-- READ ONLY. Run in Supabase SQL Editor before migration 031.
begin transaction read only;
select "threeTonnCategory", "caddyCategory", count(*) as companies
from public."Companies" group by "threeTonnCategory", "caddyCategory" order by 1, 2;
select count(*) as companies_in_combined_category
from public."Companies" where coalesce("threeTonnCategory", false) or coalesce("caddyCategory", false);
select "vehicleCategory", count(*) as active_availability
from public."VehicleAvailability" where status = 'active' and "expiresAt" > current_timestamp
group by "vehicleCategory" order by 1;
select "vehicleType", count(*) as historical_offers_to_preserve
from public."Offers" group by "vehicleType" order by 1;
commit;
