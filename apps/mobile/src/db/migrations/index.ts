import type { Migration } from '../migrator';
import { migration001 } from './001_local_schema';

/** Append new migrations here; never edit one that has shipped. */
export const MIGRATIONS: readonly Migration[] = [migration001];
