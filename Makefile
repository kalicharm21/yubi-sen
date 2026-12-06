.PHONY: run run-ai build test clean

build:
	npm run lint
	npm run build

test:
	npm test

clean:
	rm -rf dist data/eval

run:
	rm -rf data/eval
	npm run lint
	npm run build
	npx tsx src/simulation/cli/evaluate.ts

run-ai:
	@if [ -z "$$GROQ_API_KEY" ]; then \
		echo "ERROR: GROQ_API_KEY is not set. Export GROQ_API_KEY before running make run-ai."; \
		exit 1; \
	fi
	GROQ_ENABLED=true $(MAKE) run
