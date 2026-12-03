import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createModelRegistryClient,
  RegistryUnavailableError,
} from "../../src/features/models/registry-client.js";

const endpoint = { url: "http://gateway.test", token: "service-token" };
const workspace = "grp-9423d84d-cf8f-4bf8-bcd8-e9c1ab28c9fc";

function answerPages(...pages: Array<{ status: number; body: unknown }>) {
  const queue = [...pages];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      const page = queue.shift()!;
      return new Response(JSON.stringify(page.body), { status: page.status });
    }),
  );
}

function answer(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("model registry client", () => {
  it("treats a context whose MLflow workspace does not exist yet as having no models", async () => {
    answer(404, {
      error_code: "RESOURCE_DOES_NOT_EXIST",
      message: `Workspace '${workspace}' not found`,
    });

    await expect(
      createModelRegistryClient(endpoint).listModels(workspace),
    ).resolves.toEqual({ models: [], truncated: false });
  });

  it("still reports any other 404 as an unavailable registry", async () => {
    answer(404, { error_code: "ENDPOINT_NOT_FOUND" });

    await expect(
      createModelRegistryClient(endpoint).listModels(workspace),
    ).rejects.toBeInstanceOf(RegistryUnavailableError);
  });

  it("still reports server errors as an unavailable registry", async () => {
    answer(500, { error_code: "INTERNAL_ERROR" });

    await expect(
      createModelRegistryClient(endpoint).listModels(workspace),
    ).rejects.toBeInstanceOf(RegistryUnavailableError);
  });

  it("reports a RESOURCE_DOES_NOT_EXIST that is not a missing workspace as unavailable", async () => {
    answer(404, {
      error_code: "RESOURCE_DOES_NOT_EXIST",
      message: "Registered model 'x' not found",
    });

    await expect(
      createModelRegistryClient(endpoint).listModels(workspace),
    ).rejects.toBeInstanceOf(RegistryUnavailableError);
  });

  it("reports a missing workspace after the first page as unavailable", async () => {
    answerPages(
      {
        status: 200,
        body: {
          model_versions: [{ name: "m", version: "1" }],
          next_page_token: "t2",
        },
      },
      {
        status: 404,
        body: {
          error_code: "RESOURCE_DOES_NOT_EXIST",
          message: `Workspace '${workspace}' not found`,
        },
      },
    );

    await expect(
      createModelRegistryClient(endpoint).listModels(workspace),
    ).rejects.toBeInstanceOf(RegistryUnavailableError);
  });

  it("groups versions by model, newest first, with the gate status", async () => {
    answer(200, {
      model_versions: [
        {
          name: "invoice-risk",
          version: "2",
          run_id: "run-a",
          creation_timestamp: "1761350400000",
          tags: [{ key: "gate_status", value: "passed" }],
        },
        { name: "invoice-risk", version: "10", run_id: "run-b" },
        { name: "alpha", version: "1" },
      ],
    });

    await expect(
      createModelRegistryClient(endpoint).listModels(workspace),
    ).resolves.toEqual({
      truncated: false,
      models: [
        {
          name: "alpha",
          versions: [
            {
              version: "1",
              runId: null,
              createdAt: null,
              gateStatus: null,
              sourceModel: null,
              valAuc: null,
            },
          ],
        },
        {
          name: "invoice-risk",
          versions: [
            {
              version: "10",
              runId: "run-b",
              createdAt: null,
              gateStatus: null,
              sourceModel: null,
              valAuc: null,
            },
            {
              version: "2",
              runId: "run-a",
              createdAt: "2025-10-25T00:00:00.000Z",
              gateStatus: "passed",
              sourceModel: null,
              valAuc: null,
            },
          ],
        },
      ],
    });
  });

  it("reads the algorithm and validation AUC tags, ignoring invalid values", async () => {
    const tags = (sourceModel: string, valAuc: string) => [
      { key: "source_model", value: sourceModel },
      { key: "val_auc", value: valAuc },
    ];
    answer(200, {
      model_versions: [
        {
          name: "m",
          version: "1",
          tags: tags(" logistic_regression ", "0.8370"),
        },
        { name: "m", version: "2", tags: tags("   ", "1.5") },
        { name: "m", version: "3", tags: tags("x".repeat(100), "abc") },
        { name: "m", version: "4", tags: tags("gbm", "-0.1") },
        { name: "m", version: "5", tags: tags("gbm", "") },
        { name: "m", version: "6", tags: tags("gbm", "1e-1") },
        { name: "m", version: "7", tags: tags("gbm", "0x1") },
        { name: "m", version: "8", tags: tags("gbm", "1") },
      ],
    });

    const result =
      await createModelRegistryClient(endpoint).listModels(workspace);
    const pick = result.models[0]!.versions.map((v) => [
      v.version,
      v.sourceModel,
      v.valAuc,
    ]);
    expect(pick).toEqual([
      ["8", "gbm", 1],
      ["7", "gbm", null],
      ["6", "gbm", null],
      ["5", "gbm", null],
      ["4", "gbm", null],
      ["3", "x".repeat(64), null],
      ["2", null, null],
      ["1", "logistic_regression", 0.837],
    ]);
  });
});
