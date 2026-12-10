import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildInternal, parseGinRoutes, parseProtoMessages, parseProtoRoutes, routesFromProtoDir } from "./proto.js";

const proto = `
syntax = "proto3";
// service with tricky options: braces inside strings and comments { }
service CampaignService {
  rpc Delete(DeleteRequest) returns (DeleteResponse) {
    option (google.api.http) = {
      post: "/campaign/v1/Delete",
      body: "*",
    };
    option (grpc.gateway.protoc_gen_openapiv2.options.openapiv2_operation) = {
      summary: "Удалить { рассылку }"
      responses: { key: "200" value: { description: "ok" } }
    };
  }
  rpc GetInfo(mtt.x.GetInfoRequest) returns (GetInfoResponse) {
    option (google.api.http) = { get: "/campaign/v1/GetInfo" };
  }
  rpc Internal(DeleteRequest) returns (DeleteResponse) {}
  rpc Weird(DeleteRequest) returns (DeleteResponse) { option (google.api.http) = { post: "/v1/example/echo/{id}" }; }
}
message DeleteRequest {
  option (grpc.gateway.protoc_gen_openapiv2.options.openapiv2_schema) = { json_schema: { title: "x { y" } };
  // идентификатор рассылки
  uint64 id = 1 [(validate.rules).uint64 = {gt: 0}];
  optional string reason = 2 [(grpc.gateway.protoc_gen_openapiv2.options.openapiv2_field) = { description: "причина \\"удаления\\"" }];
  repeated string tags = 3;
  message Nested { string inner = 1 [(validate.rules).string.min_len = 1]; }
  enum Kind { KIND_UNSPECIFIED = 0; }
  oneof target {
    string name = 4 [(google.api.field_behavior) = REQUIRED];
    Nested nested = 5;
  }
  map<string, string> labels = 6;
  reserved 7;
}
message GetInfoRequest { string uuid = 1 [(validate.rules).string = {min_len: 1, uuid: true}]; }
`;

test("proto routes: http bindings of rpcs, braces in strings and options do not confuse the parser", () => {
  const r = parseProtoRoutes(proto, "x.proto");
  assert.deepEqual(r.map((x) => [x.path, x.http, x.rpc, x.request]), [
    ["campaign/v1/Delete", "POST", "Delete", "DeleteRequest"],
    ["campaign/v1/GetInfo", "GET", "GetInfo", "GetInfoRequest"],
  ]);
});

test("proto messages: top-level and oneof fields, required from validate rules, nested types skipped", () => {
  const m = parseProtoMessages(proto);
  assert.deepEqual(m.DeleteRequest.map((f) => [f.name, f.type, f.required]), [
    ["id", "uint64", true], ["reason", "string", false], ["tags", "repeated string", false],
    ["name", "string", true], ["nested", "Nested", false], ["labels", "map<string,string>", false],
  ]);
  assert.equal(m.DeleteRequest[0].description, "идентификатор рассылки");
  assert.equal(m.DeleteRequest[1].description, 'причина \\"удаления\\"');
  assert.deepEqual(m.GetInfoRequest.map((f) => [f.name, f.required]), [["uuid", true]]);
  assert.deepEqual(m.Nested.map((f) => f.name), ["inner"]);
});

test("gin routes from Go code", () => {
  const go = `prefixRouter.POST(\n\t\t"/messaging/v1/GetList",\n\t\tep.ms.GetList)\n r.GET("/messaging/v1/GetReceiverRegions", h)\n r.POST("/api/mtt.x.Svc/Old", h)`;
  assert.deepEqual(parseGinRoutes(go, "endpoints.go").map((r) => [r.path, r.http]), [
    ["messaging/v1/GetList", "POST"], ["messaging/v1/GetReceiverRegions", "GET"],
  ]);
});

test("routesFromProtoDir resolves request fields across files", () => {
  const dir = mkdtempSync(join(tmpdir(), "proto-"));
  mkdirSync(join(dir, "a"));
  writeFileSync(join(dir, "a", "svc.proto"), `service S { rpc Run(RunRequest) returns (E) { option (google.api.http) = { post: "/campaign/v1/Run" }; } }`);
  writeFileSync(join(dir, "msg.proto"), `message RunRequest { uint64 id = 1 [(validate.rules).uint64.gt = 0]; }`);
  const r = routesFromProtoDir(dir);
  assert.equal(r[0].path, "campaign/v1/Run");
  assert.deepEqual(r[0].params?.map((p) => [p.name, p.required]), [["id", true]]);
  assert.equal(r[0].source, "svc.proto");
  mkdirSync(join(dir, ".git"));
  assert.equal(routesFromProtoDir(join(dir, "a"))[0].source, `${dir.split("/").pop()}/a/svc.proto`);
});

test("buildInternal: skips documented and excluded, keeps hand-written fields, reports removed", () => {
  const routes = [
    { path: "campaign/v1/Run", http: "POST" as const, source: "gw/c.proto", params: [{ name: "id", type: "uint64", required: true, description: "" }] },
    { path: "campaign/v1/GetInfo", http: "POST" as const, source: "gw/c.proto" },
    { path: "manager/v1/Block", http: "POST" as const, source: "gw/m.proto" },
    { path: "messaging/v1/GenerateSMPPCredentials", http: "POST" as const, source: "endpoints.go" },
    { path: "statistics/x/v1/GetList", http: "GET" as const, source: "gw/s.proto" },
    { path: "sip/v1/BuyList", http: "POST" as const, source: "gateway/manager/sip/v1/sip_service.proto" },
  ];
  const r = buildInternal(
    { "campaign/v1/Run": { risk: "paid", description: "Запустить", note: "своё", undocumented: true }, "old/v1/Gone": { risk: "read" } },
    { "campaign/v1/GetInfo": { risk: "read" } },
    routes,
  );
  assert.deepEqual(Object.keys(r.methods), ["campaign/v1/Run", "messaging/v1/GenerateSMPPCredentials", "statistics/x/v1/GetList"]);
  assert.equal(r.methods["campaign/v1/Run"].risk, "paid");
  assert.equal(r.methods["campaign/v1/Run"].note, "своё");
  assert.equal(r.methods["campaign/v1/Run"].params?.[0].name, "id");
  assert.equal(r.methods["messaging/v1/GenerateSMPPCredentials"].risk, "danger");
  assert.equal(r.methods["statistics/x/v1/GetList"].http, "GET");
  assert.equal(r.methods["statistics/x/v1/GetList"].undocumented, true);
  assert.deepEqual(r.added, ["messaging/v1/GenerateSMPPCredentials", "statistics/x/v1/GetList"]);
  assert.deepEqual(r.gone, ["old/v1/Gone"]);
});

test("routesFromProtoDir does not take a same-named request from another package", () => {
  const dir = mkdtempSync(join(tmpdir(), "proto-"));
  mkdirSync(join(dir, "app")); mkdirSync(join(dir, "voice"));
  writeFileSync(join(dir, "app", "svc.proto"), `service A { rpc Create(CreateRequest) returns (E) { option (google.api.http) = { post: "/application/v1/Create" }; } }`);
  writeFileSync(join(dir, "app", "msg.proto"), `message CreateRequest { string application_name = 1 [(validate.rules).string.min_len = 1]; }`);
  writeFileSync(join(dir, "voice", "all.proto"), `service V { rpc Create(CreateRequest) returns (E) { option (google.api.http) = { post: "/voice-message/v1/Create" }; } }
message CreateRequest { string name = 1; uint64 media_id = 2; }`);
  writeFileSync(join(dir, "orphan.proto"), `service O { rpc Create(CreateRequest) returns (E) { option (google.api.http) = { post: "/orphan/v1/Create" }; } }`);
  const r = Object.fromEntries(routesFromProtoDir(dir).map((x) => [x.path, x.params?.map((p) => p.name)]));
  assert.deepEqual(r["application/v1/Create"], ["application_name"]);
  assert.deepEqual(r["voice-message/v1/Create"], ["name", "media_id"]);
  assert.equal(r["orphan/v1/Create"], undefined);
});
