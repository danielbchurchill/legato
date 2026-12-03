// Issue #592: every edge that credits a person with a role on a track. The
// people they point at are 'credit' nodes, or an artist of yours when the
// person is one (#273). match/edges.ts writes the first two from a file's
// own tags, and enrich/credits.ts writes all of them from MusicBrainz:
// performed_credit is a session player, whose part is the edge's label.
//
// The map seeds a place for each of these people (layout/seed.ts) and sends
// each of these lines (routes/nodes.ts), so the map options' role chips
// (src/panels/mapShow.ts) have someone to draw for every role. Before #592
// only producers and engineers had a place on the map. Migration 0061 lists
// them again, since SQL can't import this.
export const CREDIT_ROLE_EDGES = [
  "produced_by",
  "engineered_by",
  "mixed_by",
  "mastered_by",
  "performed_credit",
  "arranged_by",
  "conducted_by",
  "remixed_by",
  "dj_mixed_by",
] as const;
