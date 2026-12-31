// GitHub may replace tag_name with the draft's temporary URL slug when notes are edited.
// Both the Actions writer and the console verifier must resolve the same Release ID.
export function matchesDraftTitle(release, tag) {
  return release.name === `QianDaoLake ${tag}` || release.name === `Paseo ${tag}`;
}
export function findTaggedDraft(releases, tag) {
  const tagged = releases.filter((r) => r.tag_name === tag);
  if (tagged.length) return tagged;
  return releases.filter(
    (r) => r.draft && r.tag_name?.startsWith("untagged-") && matchesDraftTitle(r, tag),
  );
}
