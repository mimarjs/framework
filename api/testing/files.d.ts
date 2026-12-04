export declare const fakeFile: Readonly<{
    /** A file of `size` bytes (zeros), with the type the client will claim. */
    create(name: string, size: number, claimedType?: string): File;
    /** A PNG image of the given dimensions. */
    image(name: string, width: number, height: number, claimedType?: string): File;
    /** A text file. */
    text(name: string, content: string, claimedType?: string): File;
    /** A file read from disk. */
    fromPath(path: string, claimedType?: string): File;
}>;
