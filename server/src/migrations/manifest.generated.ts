// GENERATED FILE — do not edit by hand.
// Regenerate with `npm --prefix server run generate:migrations` after
// touching server/src/migrations/*.sql — see
// server/scripts/generate-migrations-manifest.mjs for why this exists.

import m0001_init from "./0001_init.sql" with { type: "text" };
import m0002_scan from "./0002_scan.sql" with { type: "text" };
import m0003_graph from "./0003_graph.sql" with { type: "text" };
import m0004_positions from "./0004_positions.sql" with { type: "text" };
import m0005_articles from "./0005_articles.sql" with { type: "text" };
import m0006_search from "./0006_search.sql" with { type: "text" };
import m0007_enrich from "./0007_enrich.sql" with { type: "text" };
import m0008_field_provenance_note from "./0008_field_provenance_note.sql" with { type: "text" };
import m0009_tag_writes from "./0009_tag_writes.sql" with { type: "text" };
import m0010_cover_art from "./0010_cover_art.sql" with { type: "text" };
import m0011_tag_columns from "./0011_tag_columns.sql" with { type: "text" };
import m0012_entities from "./0012_entities.sql" with { type: "text" };
import m0013_plays from "./0013_plays.sql" with { type: "text" };
import m0014_cover_art_archive from "./0014_cover_art_archive.sql" with { type: "text" };
import m0015_position_granularity from "./0015_position_granularity.sql" with { type: "text" };
import m0016_similarity from "./0016_similarity.sql" with { type: "text" };
import m0017_lyrics from "./0017_lyrics.sql" with { type: "text" };
import m0018_match_candidates from "./0018_match_candidates.sql" with { type: "text" };
import m0019_artist_images_descriptions from "./0019_artist_images_descriptions.sql" with { type: "text" };
import m0020_favourites from "./0020_favourites.sql" with { type: "text" };
import m0021_users from "./0021_users.sql" with { type: "text" };
import m0022_playlists from "./0022_playlists.sql" with { type: "text" };
import m0023_scan_mode from "./0023_scan_mode.sql" with { type: "text" };
import m0024_artist_member_jobs from "./0024_artist_member_jobs.sql" with { type: "text" };
import m0025_playlist_imports from "./0025_playlist_imports.sql" with { type: "text" };
import m0026_watch_status from "./0026_watch_status.sql" with { type: "text" };
import m0027_scan_stages from "./0027_scan_stages.sql" with { type: "text" };
import m0028_fuzzy_match_index from "./0028_fuzzy_match_index.sql" with { type: "text" };
import m0029_local_owner from "./0029_local_owner.sql" with { type: "text" };
import m0030_nodes_title_lookup_index from "./0030_nodes_title_lookup_index.sql" with { type: "text" };
import m0032_legato_identity from "./0032_legato_identity.sql" with { type: "text" };
import m0033_membership_bound from "./0033_membership_bound.sql" with { type: "text" };
import m0034_drop_artist_photo_mbid_flags from "./0034_drop_artist_photo_mbid_flags.sql" with { type: "text" };
import m0035_artist_credit_jobs from "./0035_artist_credit_jobs.sql" with { type: "text" };
import m0036_settled_positions from "./0036_settled_positions.sql" with { type: "text" };
import m0037_server_identity_key from "./0037_server_identity_key.sql" with { type: "text" };
import m0038_member_of_indexes from "./0038_member_of_indexes.sql" with { type: "text" };
import m0039_tunnel_credential from "./0039_tunnel_credential.sql" with { type: "text" };
import m0040_legato_sessions from "./0040_legato_sessions.sql" with { type: "text" };
import m0041_clear_same_era_ties from "./0041_clear_same_era_ties.sql" with { type: "text" };
import m0042_album_artist_map_rule from "./0042_album_artist_map_rule.sql" with { type: "text" };
import m0043_member_bound_prune from "./0043_member_bound_prune.sql" with { type: "text" };
import m0044_tunnel_credential_previous from "./0044_tunnel_credential_previous.sql" with { type: "text" };
import m0045_release_keys from "./0045_release_keys.sql" with { type: "text" };
import m0046_user_pictures from "./0046_user_pictures.sql" with { type: "text" };
import m0047_insights from "./0047_insights.sql" with { type: "text" };
import m0048_artist_name_fold from "./0048_artist_name_fold.sql" with { type: "text" };
import m0049_tag_edits from "./0049_tag_edits.sql" with { type: "text" };
import m0052_mosaic_cells from "./0052_mosaic_cells.sql" with { type: "text" };
import m0053_release_rule_by_folder from "./0053_release_rule_by_folder.sql" with { type: "text" };
import m0054_track_keys from "./0054_track_keys.sql" with { type: "text" };
import m0055_sparse_similarity from "./0055_sparse_similarity.sql" with { type: "text" };
import m0056_imported_play_counts from "./0056_imported_play_counts.sql" with { type: "text" };
import m0057_local_edges_pending from "./0057_local_edges_pending.sql" with { type: "text" };
import m0058_trash from "./0058_trash.sql" with { type: "text" };
import m0059_matches_by_hand from "./0059_matches_by_hand.sql" with { type: "text" };
import m0060_artist_line_decisions from "./0060_artist_line_decisions.sql" with { type: "text" };
import m0061_people_by_role from "./0061_people_by_role.sql" with { type: "text" };
import m0062_musicbrainz_artist_names from "./0062_musicbrainz_artist_names.sql" with { type: "text" };
import m0063_local_edges_copies from "./0063_local_edges_copies.sql" with { type: "text" };
import m0065_tag_edit_line_decisions from "./0065_tag_edit_line_decisions.sql" with { type: "text" };
import m0066_plays_started_at from "./0066_plays_started_at.sql" with { type: "text" };
import m0067_placed_positions from "./0067_placed_positions.sql" with { type: "text" };
import m0068_original_years from "./0068_original_years.sql" with { type: "text" };
import m0069_musicbrainz_genres from "./0069_musicbrainz_genres.sql" with { type: "text" };
import m0070_labels_on_the_map from "./0070_labels_on_the_map.sql" with { type: "text" };

export interface MigrationFile {
  version: number;
  file: string;
  sql: string;
}

export const MIGRATIONS: MigrationFile[] = [
  { version: 1, file: "0001_init.sql", sql: m0001_init },
  { version: 2, file: "0002_scan.sql", sql: m0002_scan },
  { version: 3, file: "0003_graph.sql", sql: m0003_graph },
  { version: 4, file: "0004_positions.sql", sql: m0004_positions },
  { version: 5, file: "0005_articles.sql", sql: m0005_articles },
  { version: 6, file: "0006_search.sql", sql: m0006_search },
  { version: 7, file: "0007_enrich.sql", sql: m0007_enrich },
  { version: 8, file: "0008_field_provenance_note.sql", sql: m0008_field_provenance_note },
  { version: 9, file: "0009_tag_writes.sql", sql: m0009_tag_writes },
  { version: 10, file: "0010_cover_art.sql", sql: m0010_cover_art },
  { version: 11, file: "0011_tag_columns.sql", sql: m0011_tag_columns },
  { version: 12, file: "0012_entities.sql", sql: m0012_entities },
  { version: 13, file: "0013_plays.sql", sql: m0013_plays },
  { version: 14, file: "0014_cover_art_archive.sql", sql: m0014_cover_art_archive },
  { version: 15, file: "0015_position_granularity.sql", sql: m0015_position_granularity },
  { version: 16, file: "0016_similarity.sql", sql: m0016_similarity },
  { version: 17, file: "0017_lyrics.sql", sql: m0017_lyrics },
  { version: 18, file: "0018_match_candidates.sql", sql: m0018_match_candidates },
  { version: 19, file: "0019_artist_images_descriptions.sql", sql: m0019_artist_images_descriptions },
  { version: 20, file: "0020_favourites.sql", sql: m0020_favourites },
  { version: 21, file: "0021_users.sql", sql: m0021_users },
  { version: 22, file: "0022_playlists.sql", sql: m0022_playlists },
  { version: 23, file: "0023_scan_mode.sql", sql: m0023_scan_mode },
  { version: 24, file: "0024_artist_member_jobs.sql", sql: m0024_artist_member_jobs },
  { version: 25, file: "0025_playlist_imports.sql", sql: m0025_playlist_imports },
  { version: 26, file: "0026_watch_status.sql", sql: m0026_watch_status },
  { version: 27, file: "0027_scan_stages.sql", sql: m0027_scan_stages },
  { version: 28, file: "0028_fuzzy_match_index.sql", sql: m0028_fuzzy_match_index },
  { version: 29, file: "0029_local_owner.sql", sql: m0029_local_owner },
  { version: 30, file: "0030_nodes_title_lookup_index.sql", sql: m0030_nodes_title_lookup_index },
  { version: 32, file: "0032_legato_identity.sql", sql: m0032_legato_identity },
  { version: 33, file: "0033_membership_bound.sql", sql: m0033_membership_bound },
  { version: 34, file: "0034_drop_artist_photo_mbid_flags.sql", sql: m0034_drop_artist_photo_mbid_flags },
  { version: 35, file: "0035_artist_credit_jobs.sql", sql: m0035_artist_credit_jobs },
  { version: 36, file: "0036_settled_positions.sql", sql: m0036_settled_positions },
  { version: 37, file: "0037_server_identity_key.sql", sql: m0037_server_identity_key },
  { version: 38, file: "0038_member_of_indexes.sql", sql: m0038_member_of_indexes },
  { version: 39, file: "0039_tunnel_credential.sql", sql: m0039_tunnel_credential },
  { version: 40, file: "0040_legato_sessions.sql", sql: m0040_legato_sessions },
  { version: 41, file: "0041_clear_same_era_ties.sql", sql: m0041_clear_same_era_ties },
  { version: 42, file: "0042_album_artist_map_rule.sql", sql: m0042_album_artist_map_rule },
  { version: 43, file: "0043_member_bound_prune.sql", sql: m0043_member_bound_prune },
  { version: 44, file: "0044_tunnel_credential_previous.sql", sql: m0044_tunnel_credential_previous },
  { version: 45, file: "0045_release_keys.sql", sql: m0045_release_keys },
  { version: 46, file: "0046_user_pictures.sql", sql: m0046_user_pictures },
  { version: 47, file: "0047_insights.sql", sql: m0047_insights },
  { version: 48, file: "0048_artist_name_fold.sql", sql: m0048_artist_name_fold },
  { version: 49, file: "0049_tag_edits.sql", sql: m0049_tag_edits },
  { version: 52, file: "0052_mosaic_cells.sql", sql: m0052_mosaic_cells },
  { version: 53, file: "0053_release_rule_by_folder.sql", sql: m0053_release_rule_by_folder },
  { version: 54, file: "0054_track_keys.sql", sql: m0054_track_keys },
  { version: 55, file: "0055_sparse_similarity.sql", sql: m0055_sparse_similarity },
  { version: 56, file: "0056_imported_play_counts.sql", sql: m0056_imported_play_counts },
  { version: 57, file: "0057_local_edges_pending.sql", sql: m0057_local_edges_pending },
  { version: 58, file: "0058_trash.sql", sql: m0058_trash },
  { version: 59, file: "0059_matches_by_hand.sql", sql: m0059_matches_by_hand },
  { version: 60, file: "0060_artist_line_decisions.sql", sql: m0060_artist_line_decisions },
  { version: 61, file: "0061_people_by_role.sql", sql: m0061_people_by_role },
  { version: 62, file: "0062_musicbrainz_artist_names.sql", sql: m0062_musicbrainz_artist_names },
  { version: 63, file: "0063_local_edges_copies.sql", sql: m0063_local_edges_copies },
  { version: 65, file: "0065_tag_edit_line_decisions.sql", sql: m0065_tag_edit_line_decisions },
  { version: 66, file: "0066_plays_started_at.sql", sql: m0066_plays_started_at },
  { version: 67, file: "0067_placed_positions.sql", sql: m0067_placed_positions },
  { version: 68, file: "0068_original_years.sql", sql: m0068_original_years },
  { version: 69, file: "0069_musicbrainz_genres.sql", sql: m0069_musicbrainz_genres },
  { version: 70, file: "0070_labels_on_the_map.sql", sql: m0070_labels_on_the_map },
];
