# Prepare Linux ARM64 wheels on macOS, Linux, or in CI without packaging host binaries.
PYTHON ?= python3
build-PlannerFunction:
	$(PYTHON) -m pip install --disable-pip-version-check --no-compile --only-binary=:all: --platform manylinux_2_28_aarch64 --platform manylinux2014_aarch64 --implementation cp --python-version 3.13 --abi cp313 --target "$(ARTIFACTS_DIR)" -r requirements.txt
	mkdir -p "$(ARTIFACTS_DIR)/app"
	cp app/*.py app/demo.json "$(ARTIFACTS_DIR)/app/"
	cp lambda_entry.py "$(ARTIFACTS_DIR)/"
