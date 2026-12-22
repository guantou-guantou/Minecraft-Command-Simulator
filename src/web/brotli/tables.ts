/** Tables of RFC 7932 that both the encoder and the decoder use. */

/** Smallest insert length and number of extra bits of each insert length code. */
export const INSERT_BASE = [0, 1, 2, 3, 4, 5, 6, 8, 10, 14, 18, 26, 34, 50, 66, 98, 130, 194, 322, 578, 1090, 2114, 6210, 22594];
export const INSERT_BITS = [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24];
/** The same for copy lengths. */
export const COPY_BASE = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18, 22, 30, 38, 54, 70, 102, 134, 198, 326, 582, 1094, 2118];
export const COPY_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24];
/** Insert and copy length code groups (of 8) of each 64 insert-and-copy symbols; the first two groups reuse the last distance. */
export const CELL_INSERT = [0, 0, 0, 0, 1, 1, 0, 2, 1, 2, 2];
export const CELL_COPY = [0, 1, 0, 1, 0, 1, 2, 0, 2, 1, 2];
/** The order in which the lengths of the code length code are stored. */
export const CODE_LENGTH_ORDER = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];
export const FIRST_DISTANCES = [4, 11, 15, 16];
