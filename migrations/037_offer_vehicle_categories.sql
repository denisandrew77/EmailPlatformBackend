-- Specific vehicles for public offers only. Company mailing and availability categories stay unchanged.
-- Retain historical values for saved offers and already-open forms; do not rewrite any records.
begin;
set local lock_timeout = '5s';
alter table public."Offers" drop constraint if exists "Offers_vehicleType_check";
alter table public."Offers" add constraint "Offers_vehicleType_check" check ("vehicleType" in (
    'Caddy', '3.5 T - Box', '3.5 T - Curtain',
    '7.5 T Truck', '10 T Truck', '12 T Truck', '15 T Truck', '18 T Truck', '24 T Truck',
    'Caddy / 3.5T Box', '3.5T Box', '3.5T CurtainSide', '7.5T Truck - 24T Truck'
));
notify pgrst, 'reload schema';
commit;
