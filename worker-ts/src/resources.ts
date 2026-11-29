/** Static data files (backend/geodata/), bundled with the Worker. */
export interface ResourceLoader {
  /** The file's content, or null when it is not available. */
  readBytes(name: string): Promise<Uint8Array | null>;
}
