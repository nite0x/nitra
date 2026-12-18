import {fileURLToPath} from "node:url"
import path from "node:path"

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

export const reportDir = path.join(root, "reports/go-fix")

export const lintConfig = path.join(root, ".golangci.deep.yml")

export const defaultScanTarget = "./internal/..."