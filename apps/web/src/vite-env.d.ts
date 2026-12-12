/// <reference types="vite/client" />

interface ImportMetaEnv {
    /** 默认同源 /api/v1。自定义地址需包含 /api/v1，填 mock 可启用本机演示。 */
    readonly VITE_YUMU_API_BASE?: string;
}
