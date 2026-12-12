/// <reference types="vite/client" />

interface ImportMetaEnv {
    /** 悦目助手后端地址，不含 /api/v1；留空时使用浏览器内的模拟接口演示完整流程。 */
    readonly VITE_YUMU_API_BASE?: string;
}
