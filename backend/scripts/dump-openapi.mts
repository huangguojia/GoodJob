import { app } from "../src/server.js";
import { createOpenApiDocument } from "../src/swagger.js";
const doc = createOpenApiDocument(app);
console.log(JSON.stringify(doc));
