-- Apply after the Pages bundle uses the explicit public venue projection.
drop policy "Public evaluations are readable" on public.evaluations;
revoke all on public.evaluations from public, anon, authenticated;
revoke all on public.venues from public, anon, authenticated;
grant select (
  id, name, city, address, phone, website, events_url, instagram, wpn_premium,
  distance_miles, operating_status, research_status, last_verified, lifecycle_state
) on public.venues to anon, authenticated;

revoke select on public.community_discovery_candidates from public, anon, authenticated;
revoke execute on function public.reconcile_known_title_missing_occurrences(uuid, boolean)
  from public, anon, authenticated;
