import { createServer } from "node:http";

createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/plain" });
  response.end(`node site ok port=${process.env.PORT} greeting=${process.env.SMOKE_GREETING ?? "unset"}`);
}).listen(Number(process.env.PORT ?? 3000), "0.0.0.0");
