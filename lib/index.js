/**
 * dsh-image-model-router: route an agent request to a vision model when the
 * user message contains an image, and keep the original model otherwise.
 *
 * This plugin listens to two agent-scoped events:
 *
 *   - `agent/pre-step` (waterfall) runs before a step's messages are
 *     finalized. It inspects the proposed messages; when any message carries
 *     an image block (directly or nested inside a tool-result), it flags that
 *     agent for a vision-model request.
 *   - `agent/request` (waterfall) resolves the frozen call config the machine
 *     would use, then, for a flagged agent, swaps in the configured vision
 *     provider/model and clears the flag.
 *
 * The flag lives in a WeakMap keyed by the agent object, so it is reclaimed
 * as soon as the agent is disposed and can never leak across agents or turns.
 *
 * @module @blue/dsh-image-model-router
 */

/** Default vision route when the profile does not override it. */
const DEFAULT_VISION_PROVIDER = 'deepseek-official';
const DEFAULT_VISION_MODEL = 'deepseek-v4-flash-vision-exp';

export const name = 'dsh-image-model-router';

export const inject = [];

/**
 * Recursively detect an image block inside typed model content, walking
 * nested tool-result content the same way the harness image policy does.
 * @param {unknown} content - typed model content blocks.
 * @returns {boolean} true when any block (at any nesting depth) is an image.
 */
function contentHasImage(content) {
	if (!Array.isArray(content)) return false;
	return content.some((block) => {
		if (block == null || typeof block !== 'object') return false;
		if (block.type === 'image') return true;
		if (block.type === 'tool-result' && Array.isArray(block.content)) {
			return contentHasImage(block.content);
		}
		return false;
	});
}

/**
 * True when any of the proposed messages carries an image.
 * @param {unknown} messages - proposed user messages for one step.
 * @returns {boolean}
 */
function messagesHaveImage(messages) {
	if (!Array.isArray(messages)) return false;
	return messages.some((message) => {
		if (message == null || typeof message !== 'object') return false;
		return contentHasImage(message.content);
	});
}

export function apply(ctx, config = {}) {
	const provider = config.provider || DEFAULT_VISION_PROVIDER;
	const model = config.model || DEFAULT_VISION_MODEL;

	/** Per-agent flag: the next `agent/request` should use the vision model. */
	const visionPending = new WeakMap();

	// Runs before each step's messages are finalized. Scope-filtered dispatch
	// means this listener sees only the agent that owns the step.
	const offPreStep = ctx.on('agent/pre-step', (payload, next) => {
		if (payload && payload.agent != null && messagesHaveImage(payload.messages)) {
			visionPending.set(payload.agent, true);
		}
		return next();
	});

	// Runs when the frozen call config is resolved. For a flagged agent, swap
	// in the vision route once, then clear the flag.
	const offRequest = ctx.on('agent/request', async (payload, next) => {
		const resolved = await next();
		if (payload && payload.agent != null && visionPending.get(payload.agent) === true) {
			visionPending.delete(payload.agent);
			if (resolved && typeof resolved === 'object') {
				return {
					...resolved,
					provider,
					model,
				};
			}
		}
		return resolved;
	});

	return () => {
		offPreStep();
		offRequest();
	};
}

export default { name, inject, apply };
