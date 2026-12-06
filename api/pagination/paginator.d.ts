import { MimarError } from '../errors/index.ts';
/** Extra query-string parameters for a paginator's links: `{ search: 'tea', tags: ['a', 'b'] }`. */
export type PageQuery = Readonly<Record<string, string | number | boolean | null | undefined | readonly (string | number)[]>>;
export interface PageOptions {
    /** The page to read. Default: the current request's `?page=` (1 when absent or not a page number). */
    readonly page?: number;
    /** The query-string parameter that holds the page. Default `page`. */
    readonly pageName?: string;
    /** The path the links point to. Default: the current request's path. */
    readonly path?: string;
    /** More query-string parameters for the links, such as the filters of a list. */
    readonly query?: PageQuery;
}
export interface CursorOptions {
    /** The cursor to start from. Default: the current request's `?cursor=`. */
    readonly cursor?: string | null;
    /** The query-string parameter that holds the cursor. Default `cursor`. */
    readonly cursorName?: string;
    /** The path the links point to. Default: the current request's path. */
    readonly path?: string;
    /** More query-string parameters for the links. */
    readonly query?: PageQuery;
}
/** One entry of `links`: the previous page, each page number or a `...` gap, and the next page. */
export interface PaginationLink {
    readonly url: string | null;
    readonly label: string;
    readonly page: number | null;
    readonly active: boolean;
}
export declare class InvalidPageError extends MimarError {
    constructor(message: string);
}
/** Where a page paginator reads its page, and where its links point. */
export interface PageContext {
    readonly page: number;
    readonly pageName: string;
    readonly path: string;
    readonly query: PageQuery;
}
/** The page and the links' path for `paginate()` and `simplePaginate()`, from the options or the current request. */
export declare function pageContext(helper: string, options?: PageOptions): PageContext;
/** The number of rows per page: a whole number of at least 1. */
export declare function perPageOf(helper: string, value: unknown): number;
export interface PaginatorInit<T> {
    readonly data: readonly T[];
    readonly total: number;
    readonly perPage: number;
    readonly currentPage: number;
    readonly path: string;
    readonly pageName?: string;
    readonly query?: PageQuery;
}
/** A page of rows with the total: `paginate()`. */
export declare class Paginator<T> implements Iterable<T> {
    #private;
    readonly data: readonly T[];
    readonly currentPage: number;
    readonly perPage: number;
    readonly total: number;
    readonly lastPage: number;
    /** The number of the first row on this page, counted from 1; null on an empty page. */
    readonly from: number | null;
    readonly to: number | null;
    readonly path: string;
    readonly firstPageUrl: string;
    readonly lastPageUrl: string;
    readonly nextPageUrl: string | null;
    readonly prevPageUrl: string | null;
    readonly links: readonly PaginationLink[];
    /** The query parameter that carries the page number. */
    readonly pageName: string;
    constructor(init: PaginatorInit<T>);
    /** The link to a page. */
    url(page: number): string;
    hasPages(): boolean;
    hasMorePages(): boolean;
    onFirstPage(): boolean;
    onLastPage(): boolean;
    isEmpty(): boolean;
    /** The same page with each row changed: `posts.map(toPostCard)`. */
    map<U>(change: (row: T, index: number) => U): Paginator<U>;
    [Symbol.iterator](): Iterator<T>;
    /** What the client receives: the rows and the page's links, typed for `Wire` in mimarjs/client. */
    toJSON(): Pick<Paginator<T>, 'data' | 'currentPage' | 'perPage' | 'total' | 'lastPage' | 'from' | 'to' | 'path' | 'firstPageUrl' | 'lastPageUrl' | 'nextPageUrl' | 'prevPageUrl' | 'links'>;
}
export interface SimplePaginatorInit<T> {
    readonly data: readonly T[];
    readonly perPage: number;
    readonly currentPage: number;
    /** Whether a row exists after this page (the query read one more than a page). */
    readonly hasMore: boolean;
    readonly path: string;
    readonly pageName?: string;
    readonly query?: PageQuery;
}
/** A page of rows without the total, so without a count query: `simplePaginate()`. */
export declare class SimplePaginator<T> implements Iterable<T> {
    #private;
    readonly data: readonly T[];
    readonly currentPage: number;
    readonly perPage: number;
    readonly from: number | null;
    readonly to: number | null;
    readonly path: string;
    readonly firstPageUrl: string;
    readonly nextPageUrl: string | null;
    readonly prevPageUrl: string | null;
    readonly links: readonly PaginationLink[];
    /** The query parameter that carries the page number. */
    readonly pageName: string;
    constructor(init: SimplePaginatorInit<T>);
    url(page: number): string;
    hasMorePages(): boolean;
    onFirstPage(): boolean;
    isEmpty(): boolean;
    map<U>(change: (row: T, index: number) => U): SimplePaginator<U>;
    [Symbol.iterator](): Iterator<T>;
    /** What the client receives: the rows and the page's links, typed for `Wire` in mimarjs/client. */
    toJSON(): Pick<SimplePaginator<T>, 'data' | 'currentPage' | 'perPage' | 'from' | 'to' | 'path' | 'firstPageUrl' | 'nextPageUrl' | 'prevPageUrl' | 'links'>;
}
/** A position in an ordered query: the values of the ordering columns at one row, and the direction to read. */
export interface Cursor {
    /** The ordering columns, as the database names them. */
    readonly columns: readonly string[];
    readonly values: readonly unknown[];
    /** True for the rows after the position, false for the rows before it. */
    readonly next: boolean;
}
/** A cursor as the string a link carries: its JSON, base64url, then a signature with the application key. */
export declare function encodeCursor(cursor: Cursor): string;
/** The cursor a string carries, or null when it is missing, altered, or made for other columns. */
export declare function decodeCursor(encoded: unknown, columns: readonly string[]): Cursor | null;
/** Where a cursor paginator reads its cursor, and where its links point. */
export interface CursorContext {
    /** The cursor as given or read from the request; decode it with decodeCursor() once the columns are known. */
    readonly cursor: string | null;
    readonly cursorName: string;
    readonly path: string;
    readonly query: PageQuery;
}
export declare function cursorContext(helper: string, options?: CursorOptions): CursorContext;
export interface CursorPaginatorInit<T> {
    readonly data: readonly T[];
    readonly perPage: number;
    readonly path: string;
    /** The cursor of the next page, already encoded; null on the last page. */
    readonly nextCursor: string | null;
    readonly prevCursor: string | null;
    readonly cursorName?: string;
    readonly query?: PageQuery;
}
/** A page of rows by position in an ordered query, not by page number: `cursorPaginate()`. */
export declare class CursorPaginator<T> implements Iterable<T> {
    #private;
    readonly data: readonly T[];
    readonly perPage: number;
    readonly path: string;
    readonly nextCursor: string | null;
    readonly prevCursor: string | null;
    readonly nextPageUrl: string | null;
    readonly prevPageUrl: string | null;
    /** The query parameter that carries the cursor. */
    readonly cursorName: string;
    constructor(init: CursorPaginatorInit<T>);
    hasMorePages(): boolean;
    onFirstPage(): boolean;
    isEmpty(): boolean;
    map<U>(change: (row: T, index: number) => U): CursorPaginator<U>;
    [Symbol.iterator](): Iterator<T>;
    /** What the client receives: the rows and the page's links, typed for `Wire` in mimarjs/client. */
    toJSON(): Pick<CursorPaginator<T>, 'data' | 'perPage' | 'path' | 'nextCursor' | 'prevCursor' | 'nextPageUrl' | 'prevPageUrl'>;
}
