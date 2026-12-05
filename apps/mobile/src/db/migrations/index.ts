import type { Migration } from '../migrator';
import { migration001 } from './001_local_schema';
import { migration002 } from './002_repayment_method';

/** Append new migrations here; never edit one that has shipped. */
export const MIGRATIONS: readonly Migration[] = [migration001, migration002];
