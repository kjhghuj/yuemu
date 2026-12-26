import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { applicationActions, commands, menus, nodes } from "@infinite-canvas/plugin-sdk/builtin";
import { statusActions } from "./application-actions";
import { addGroup, addGroupCommand } from "./commands/add-group";
import { arrange, arrangeCommand } from "./commands/arrange";
import { canvasMenu } from "./menus/canvas";
import { directorAgent } from "./nodes/director-agent";
import { review } from "./nodes/review";
import { generator } from "./nodes/video-generator";
import { productImages } from "./nodes/product-images";
import { referenceVideo } from "./nodes/reference-video";
import { result } from "./nodes/video-result";

export default definePlugin({
    contributions: [
        contribute(nodes, { id: referenceVideo.type, value: referenceVideo }),
        contribute(nodes, { id: productImages.type, value: productImages }),
        contribute(nodes, { id: directorAgent.type, value: directorAgent }),
        contribute(nodes, { id: review.type, value: review }),
        contribute(nodes, { id: generator.type, value: generator }),
        contribute(nodes, { id: result.type, value: result }),
        contribute(commands, { id: addGroup.id, value: addGroupCommand }),
        contribute(commands, { id: arrange.id, value: arrangeCommand }),
        contribute(menus, { id: canvasMenu.id, value: canvasMenu }),
        contribute(applicationActions, { id: "yumu-ecommerce:status-actions", value: statusActions }),
    ],
});
