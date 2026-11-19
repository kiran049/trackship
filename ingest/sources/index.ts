import type { Source } from '../types.ts';
import { ashby } from './ats/ashby.ts';
import { greenhouse } from './ats/greenhouse.ts';
import { lever } from './ats/lever.ts';
import { workday } from './ats/workday.ts';
import { discord } from './discord/index.ts';
import { simplify } from './simplify.ts';
import { vansh } from './vansh.ts';

/**
 * All sources, in priority order. When the same role appears in several
 * sources, the earliest one here supplies its company/title/URL/category.
 *
 * To add a source: implement `Source` in a new file and add it to this list.
 */
export const SOURCES: Source[] = [simplify, greenhouse, lever, ashby, workday, vansh, discord];
