/**
 * Lets the Worker tests import source modules the way the bundler does: an
 * extensionless relative import such as `../src/lib/hosting-dns` resolves to the
 * `.ts` file beside it. Node's ESM resolver requires the extension, so the tests
 * would otherwise only be able to cover modules that import nothing.
 *
 * Used by the `test` script: `node --import ./test/ts-resolve.mjs --test ...`.
 */
import { register } from "node:module";
import { pathToFileURL } from "node:url";

register("./ts-resolve-hooks.mjs", pathToFileURL(import.meta.filename));
