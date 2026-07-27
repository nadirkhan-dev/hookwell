import type { Migration } from "../migrate";
import { migration001 } from "./001-initial";
import { migration002 } from "./002-multi-tenancy";

/**
 * The ordered migration list.
 *
 * Append only. A migration that has shipped must never be edited — an installation
 * that already ran it would not re-run the corrected version, so the two databases
 * would silently diverge. Fix a mistake by adding the next migration.
 */
export const MIGRATIONS: readonly Migration[] = [migration001, migration002];
