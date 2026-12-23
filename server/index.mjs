// Короткая точка входа для Node/PM2: npm start -> node server/index.mjs.
// nginx на HB.BY статически отдаёт существующие .js из docroot, поэтому
// точка входа имеет расширение .mjs (оно уходит в Node и не отдаётся как файл).
import './main.mjs'
