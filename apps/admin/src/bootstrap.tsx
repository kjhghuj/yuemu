import React from "react";
import { createRoot } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";
import { RouterProvider } from "react-router-dom";
import { router } from "./router";
import { Providers } from "./providers";

document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <Providers>
            <RouterProvider router={router} />
        </Providers>
    </React.StrictMode>,
);
