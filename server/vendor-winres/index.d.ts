// The few calls osshellpack.ts makes of resedit 3.1.1 (./README.md).
export const NtExecutable: { from(b: ArrayBuffer | Buffer, o?: { ignoreCert?: boolean }): any; createEmpty(is32?: boolean, isDll?: boolean): any };
export const NtExecutableResource: { from(e: any): any; createEmpty?(): any };
export const Data: { IconFile: { from(b: ArrayBuffer | Buffer): { icons: { data: any }[] } } };
export const Resource: { IconGroupEntry: any; VersionInfo: any };
