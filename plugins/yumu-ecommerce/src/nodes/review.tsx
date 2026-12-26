import { directorAgent } from "./director-agent";
import { TYPES } from "../lib/types";

export const review = {
    ...directorAgent,
    type: TYPES.review,
    title: "提示词审核",
    description: "编辑分镜，与导演对话并确认提交",
    defaultSize: { width: 400, height: 600 },
};
