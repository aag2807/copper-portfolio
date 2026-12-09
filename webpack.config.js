const path = require("path");
const CopyPlugin = require("copy-webpack-plugin");

module.exports = {
	entry: {
		"lua-framework": "./js/main.js",
		// the playground's sandboxed run frame (public/sandbox.html)
		"lua-sandbox": "./js/sandbox.js",
	},
	plugins: [
		new CopyPlugin({
			patterns: [
				// Self-hosted Lua engine: wasmoon would otherwise fetch it from unpkg.
				{ from: "node_modules/wasmoon/dist/glue.wasm", to: path.resolve(__dirname, "public/framework") },
			],
		}),
	],
	resolve: {
		fallback: {
			path: false,
			fs: false,
			child_process: false,
			crypto: false,
			url: false,
			module: false,
		},
	},
	output: {
		filename: "[name].js",
		path: path.resolve(__dirname, "public/framework"),
		clean: true,
	},
	experiments: {
		topLevelAwait: true,
		asyncWebAssembly: true,
	},
	mode: "production",
};
