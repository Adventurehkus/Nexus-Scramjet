"use strict";

const params = new URLSearchParams(window.location.search);
/**
 * @type {HTMLFormElement}
 */
const form = document.getElementById("sj-form");
/**
 * @type {HTMLInputElement}
 */
const address = document.getElementById("sj-address");
/**
 * @type {HTMLInputElement}
 */
const searchEngine = document.getElementById("sj-search-engine");
/**
 * @type {HTMLParagraphElement}
 */
const error = document.getElementById("sj-error");
/**
 * @type {HTMLPreElement}
 */
const errorCode = document.getElementById("sj-error-code");
/**
 * @type {HTMLParagraphElement}
 */
const launchStatus = document.getElementById("launch-status");
/**
 * @type {HTMLSpanElement}
 */
const launchSpinner = document.getElementById("launch-spinner");
/**
 * @type {HTMLDivElement}
 */
const launchErrorPanel = document.getElementById("launch-error-panel");
/**
 * @type {HTMLParagraphElement}
 */
const launchErrorMessage = document.getElementById("launch-error-message");
/**
 * @type {HTMLDetailsElement}
 */
const launchErrorDetails = document.getElementById("launch-error-details");
/**
 * @type {HTMLPreElement}
 */
const launchErrorCode = document.getElementById("launch-error-code");
/**
 * @type {HTMLButtonElement}
 */
const launchRetry = document.getElementById("launch-retry");
/** @type {HTMLElement} */
const browserToolbar = document.getElementById("browser-toolbar");
/** @type {HTMLFormElement} */
const browserAddressForm = document.getElementById("browser-address-form");
/** @type {HTMLInputElement} */
const browserAddress = document.getElementById("browser-address");
/** @type {HTMLSelectElement} */
const themeSelect = document.getElementById("theme-select");
/** @type {HTMLButtonElement} */
const browserBack = document.getElementById("browser-back");
/** @type {HTMLButtonElement} */
const browserForward = document.getElementById("browser-forward");
/** @type {HTMLButtonElement} */
const browserReload = document.getElementById("browser-reload");

const { ScramjetController } = $scramjetLoadController();

const scramjet = new ScramjetController({
	files: {
		wasm: "/scram/scramjet.wasm.wasm",
		all: "/scram/scramjet.all.js",
		sync: "/scram/scramjet.sync.js",
	},
});

let scramjetInitialization = null;
let currentFrame = null;
let lastRequestedUrl = null;
let launchTimeoutId = null;

const themeColors = {
	nexus: "#1e1e2e",
	midnight: "#0b1020",
	light: "#f5f6fa",
};

function applyTheme(theme) {
	if (!Object.prototype.hasOwnProperty.call(themeColors, theme)) return;

	document.documentElement.dataset.theme = theme;
	themeSelect.value = theme;

	try {
		localStorage.setItem("nexus-scramjet-theme", theme);
	} catch {
		// Keep the in-memory theme working when browser storage is unavailable.
	}

	document
		.querySelector('meta[name="theme-color"]')
		?.setAttribute("content", themeColors[theme]);
}

function clearLaunchTimeout() {
	if (launchTimeoutId !== null) {
		window.clearTimeout(launchTimeoutId);
		launchTimeoutId = null;
	}
}

applyTheme(document.documentElement.dataset.theme || "nexus");

themeSelect.addEventListener("change", () => {
	applyTheme(themeSelect.value);
});

function initializeScramjet() {
	if (!scramjetInitialization) {
		scramjetInitialization = Promise.resolve()
			.then(() => scramjet.init())
			.catch((initializationError) => {
				scramjetInitialization = null;
				throw initializationError;
			});
	}

	return scramjetInitialization;
}

const connection = new BareMux.BareMuxConnection("/baremux/worker.js");

function setLoading(message) {
	document.documentElement.dataset.launchState = "loading";
	launchStatus.textContent = message;
	launchSpinner.hidden = false;
	launchErrorPanel.hidden = true;
	launchRetry.hidden = true;
}

function setLaunchReady() {
	clearLaunchTimeout();
	document.documentElement.dataset.launchState = "ready";
	launchSpinner.hidden = true;
	launchErrorPanel.hidden = true;
	browserToolbar.hidden = false;
	if (lastRequestedUrl) browserAddress.value = lastRequestedUrl;
}

function showLaunchError(message, cause) {
	clearLaunchTimeout();
	document.documentElement.dataset.launchState = "error";
	launchStatus.textContent = "Unable to open this website";
	launchSpinner.hidden = true;
	launchErrorPanel.hidden = false;
	browserToolbar.hidden = !currentFrame;
	launchErrorMessage.textContent = message;

	const details = cause
		? cause.stack || cause.message || String(cause)
		: "";
	launchErrorCode.textContent = details;
	launchErrorDetails.hidden = !details;
	launchRetry.hidden = !lastRequestedUrl;

	error.textContent = message;
	errorCode.textContent = details;

	if (cause) {
		console.error("Nexus Scramjet launch failed:", cause);
	}
}

async function launch(rawUrl) {
	let targetUrl;

	try {
		const parsedUrl = new URL(rawUrl);
		if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
			throw new Error("Only HTTP and HTTPS URLs are supported.");
		}
		targetUrl = parsedUrl.toString();
	} catch (validationError) {
		lastRequestedUrl = null;
		showLaunchError("Enter a valid HTTP or HTTPS website address.", validationError);
		return;
	}

	lastRequestedUrl = targetUrl;
	clearLaunchTimeout();
	browserToolbar.hidden = false;
	browserAddress.value = targetUrl;
	setLoading("Preparing your website...");

	if (currentFrame?.frame) {
		currentFrame.frame.remove();
		currentFrame = null;
	}

	try {
		if (navigator.onLine === false) {
			throw new Error("Your device appears to be offline.");
		}

		await registerSW();
		setLoading("Initializing Scramjet...");
		await initializeScramjet();

		const wispUrl =
			(location.protocol === "https:" ? "wss" : "ws") +
			"://" +
			location.host +
			"/wisp/";

		setLoading("Connecting to the proxy...");
		if ((await connection.getTransport()) !== "/libcurl/index.mjs") {
			await connection.setTransport("/libcurl/index.mjs", [
				{ websocket: wispUrl },
			]);
		}

		setLoading("Opening website...");
		const frame = scramjet.createFrame();
		frame.frame.id = "sj-frame";
		frame.frame.title = "Proxied website";

		// Ignore the iframe's initial about:blank document. Scramjet's rewritten
		// destination is assigned before insertion so the first real load is the
		// one that can dismiss the overlay.
		frame.frame.addEventListener("load", () => {
			if (currentFrame !== frame) return;

			let loadedHref = "";
			try {
				loadedHref = frame.frame.contentWindow?.location.href || "";
			} catch {
				// A non-readable document is not evidence that the proxy page is ready.
				return;
			}

			if (!loadedHref || loadedHref === "about:blank") return;

			try {
				if (new URL(loadedHref).origin !== location.origin) return;
			} catch {
				return;
			}

			setLaunchReady();
		});

		currentFrame = frame;
		frame.go(targetUrl);
		document.body.appendChild(frame.frame);

		// A failed proxy route must not leave the spinner running forever.
		launchTimeoutId = window.setTimeout(() => {
			if (currentFrame !== frame || document.documentElement.dataset.launchState !== "loading") {
				return;
			}

			frame.frame.remove();
			currentFrame = null;
			showLaunchError(
				"This website is taking too long to load. Check your connection and try again.",
				new Error("The proxied page did not finish loading within 45 seconds.")
			);
		}, 45000);
	} catch (launchError) {
		if (currentFrame?.frame) {
			currentFrame.frame.remove();
		}
		currentFrame = null;

		const offline = navigator.onLine === false;
		showLaunchError(
			offline
				? "Your device appears to be offline. Reconnect and try again."
				: "Scramjet could not initialize or connect to the proxy. Please try again.",
			launchError
		);
	}
}

form.addEventListener("submit", (event) => {
	event.preventDefault();

	try {
		const url = search(address.value, searchEngine.value);
		browserAddress.value = url;
		void launch(url);
	} catch (searchError) {
		lastRequestedUrl = null;
		showLaunchError("The search or website address could not be processed.", searchError);
	}
});

browserAddressForm.addEventListener("submit", (event) => {
	event.preventDefault();

	try {
		const url = search(browserAddress.value, searchEngine.value);
		void launch(url);
	} catch (searchError) {
		lastRequestedUrl = null;
		showLaunchError("The search or website address could not be processed.", searchError);
	}
});

browserBack.addEventListener("click", () => currentFrame?.back());
browserForward.addEventListener("click", () => currentFrame?.forward());
browserReload.addEventListener("click", () => currentFrame?.reload());

launchRetry.addEventListener("click", () => {
	if (lastRequestedUrl) {
		void launch(lastRequestedUrl);
	}
});

window.addEventListener("offline", () => {
	if (document.documentElement.dataset.launchState === "loading") {
		showLaunchError(
			"Your device lost its internet connection. Reconnect and try again.",
			new Error("The browser reported that it is offline.")
		);
	}
});

// Support direct-launch URLs such as:
// https://scholarpath.enzonic.dev/?url=https%3A%2F%2Fopen.spotify.com%2F
const directUrl = params.get("url");
if (params.has("url")) {
	browserAddress.value = directUrl || "";
	void launch(directUrl || "");
}
