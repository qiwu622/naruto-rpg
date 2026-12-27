import { sanitizeTimelinePersistenceValue } from '../core/timeline-save-schema.js';
import { saveJsonContainsText } from '../core/save-json-stream.js';
import { SHARED_PAYLOAD_ENCODING } from '../core/timeline-payload-chunks.js';
import { isCompressedTimelineNode } from '../core/timeline-node-codec.js';
import { deepClone } from '../utils/format.js';

export const NON_AGENT_MULTIPLAYER_META_FIELD = '_multiplayer_non_agent_metadata';
const PERSONAL_MULTIPLAYER_TIMELINE_SCHEMA = 'naruto.multiplayer-personal-timeline/v1';
const MULTIPLAYER_TO_SINGLEPLAYER_CODEC = 'naruto.multiplayer-to-singleplayer/v1';
const MULTIPLAYER_RECORD_SIDECAR_SCHEMA = 'naruto.multiplayer-record-sidecar/v1';
const SERVER_REIMPORT_CAPSULE_SCHEMA = 'naruto.multiplayer-server-reimport-capsule/v1';
export const LINGXI_TIMELINE_IMPACT_SCHEMA = 'naruto.lingxi-timeline-impact/v1';

export function isTimelinePlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Atomic branch operations decompress a read copy, without changing IndexedDB
// first. Reject a changed source before using that copy inside the transaction.
export function sameTimelineNodeRead(left, right) {
  if (!left || !right) return false;
  const { payload: leftPayload, ...leftFields } = left;
  const { payload: rightPayload, ...rightFields } = right;
  if (JSON.stringify(leftFields) !== JSON.stringify(rightFields)) return false;
  if (leftPayload == null || rightPayload == null) return leftPayload == null && rightPayload == null;
  if (left.payload_encoding === SHARED_PAYLOAD_ENCODING) return JSON.stringify(leftPayload) === JSON.stringify(rightPayload);
  const bytes = value => value instanceof ArrayBuffer ? new Uint8Array(value)
    : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : Array.isArray(value) ? Uint8Array.from(value) : null;
  const a = bytes(leftPayload), b = bytes(rightPayload);
  return Boolean(a && b && a.length === b.length && a.every((value, index) => value === b[index]));
}

export function assertNonAgentMultiplayerMetadata(data) {
  const fields = [
    'schema',
    'codec',
    'multiplayer_export',
    'multiplayer_record_sidecar'
  ];
  const multiplayerFieldsPresent = [
    'multiplayer_export',
    'multiplayer_record_sidecar'
  ].some(field => Object.prototype.hasOwnProperty.call(data, field));
  if (!multiplayerFieldsPresent) return null;
  const present = fields.filter(field => Object.prototype.hasOwnProperty.call(data, field));
  if (present.length !== fields.length
    || data.schema !== PERSONAL_MULTIPLAYER_TIMELINE_SCHEMA
    || data.codec !== MULTIPLAYER_TO_SINGLEPLAYER_CODEC
    || !isTimelinePlainRecord(data.multiplayer_export)
    || !isTimelinePlainRecord(data.multiplayer_record_sidecar)) {
    throw new Error('联机个人存档的 non-Agent 元数据不完整');
  }
  const sidecar = data.multiplayer_record_sidecar;
  const capsule = sidecar.server_reimport_capsule;
  if (sidecar.schema !== MULTIPLAYER_RECORD_SIDECAR_SCHEMA
    || sidecar.inject_to_agent !== false
    || sidecar.counterpart_private_pov_included !== false
    || !Array.isArray(sidecar.actor_bindings)
    || sidecar.actor_bindings.length !== 2
    || !Array.isArray(sidecar.multiplayer_records)
    || !isTimelinePlainRecord(capsule)
    || capsule.schema !== SERVER_REIMPORT_CAPSULE_SCHEMA
    || capsule.inject_to_agent !== false) {
    throw new Error('联机个人存档的 sidecar 不是可隔离的 non-Agent 元数据');
  }
  if (sidecar.actor_bindings.some(binding => (
    !isTimelinePlainRecord(binding)
    || binding.inject_to_agent !== false
    || typeof binding.opaque_binding_token !== 'string'
    || !binding.opaque_binding_token
  )) || sidecar.multiplayer_records.some(record => (
    !isTimelinePlainRecord(record) || record.inject_to_agent !== false
  ))) {
    throw new Error('联机个人存档包含可注入 Agent 的 sidecar 条目');
  }
  if (saveJsonContainsText({ nodes: data.nodes, branches: data.branches, meta: data.meta },
    sidecar.actor_bindings.map(binding => binding.opaque_binding_token))) {
    throw new Error('联机角色绑定 token 不能进入 Agent 可见时间线');
  }
  return sanitizeTimelinePersistenceValue({
    schema: data.schema,
    codec: data.codec,
    multiplayer_export: data.multiplayer_export,
    multiplayer_record_sidecar: sidecar
  }, 'timeline_non_agent_multiplayer_metadata');
}

export function splitPersistedTimelineMeta(metaEntry) {
  if (!isTimelinePlainRecord(metaEntry) || !isTimelinePlainRecord(metaEntry.value)) {
    return { meta: metaEntry, multiplayer: null };
  }
  const {
    [NON_AGENT_MULTIPLAYER_META_FIELD]: multiplayer,
    ...value
  } = metaEntry.value;
  return {
    meta: { ...metaEntry, value },
    multiplayer: isTimelinePlainRecord(multiplayer)
      ? sanitizeTimelinePersistenceValue(multiplayer, 'timeline_non_agent_multiplayer_metadata')
      : null
  };
}

export function persistenceValuesEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => persistenceValuesEqual(value, right[index]));
  }
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => (
      key === rightKeys[index] && persistenceValuesEqual(left[key], right[key])
    ));
}

export function compareTimelinePosition(left, right) {
  return (Number(left?.depth) || 0) - (Number(right?.depth) || 0)
    || (Number(left?.turn_number) || 0) - (Number(right?.turn_number) || 0)
    || (Number(left?.created_at || left?.real_timestamp) || 0)
      - (Number(right?.created_at || right?.real_timestamp) || 0)
    || String(left?.id || '').localeCompare(String(right?.id || ''));
}

export function latestTimelineNode(nodes = []) {
  return [...nodes].sort(compareTimelinePosition).at(-1) || null;
}

export function collectForwardDescendantIds(targetNodeId, nodes = []) {
  const byId = new Map(nodes.filter(node => node?.id).map(node => [node.id, node]));
  const descendantIds = new Set();
  const pending = [];
  const target = byId.get(targetNodeId);
  if (Array.isArray(target?.children_ids)) pending.push(...target.children_ids);
  while (pending.length) {
    const nodeId = pending.pop();
    if (!nodeId || nodeId === targetNodeId || descendantIds.has(nodeId)) continue;
    const node = byId.get(nodeId);
    if (!node) continue;
    descendantIds.add(nodeId);
    if (!Array.isArray(node.children_ids)) throw new Error(`节点 ${nodeId} children_ids 无效`);
    pending.push(...node.children_ids);
  }
  for (const node of nodes) {
    if (!node?.id || node.id === targetNodeId || descendantIds.has(node.id)) continue;
    const visited = new Set();
    let cursor = node;
    while (cursor?.parent_id) {
      if (visited.has(cursor.id)) break;
      visited.add(cursor.id);
      if (cursor.parent_id === targetNodeId) {
        descendantIds.add(node.id);
        break;
      }
      cursor = byId.get(cursor.parent_id);
    }
  }
  return descendantIds;
}

export function alignRestoredSnapshotBranch(snapshot, nodeId, branchId) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot;
  const targetBranch = typeof branchId === 'string' && branchId ? branchId : null;
  if (!targetBranch) return snapshot;
  const currentActive = snapshot._meta?.active_branch;
  snapshot._meta = snapshot._meta && typeof snapshot._meta === 'object' && !Array.isArray(snapshot._meta)
    ? snapshot._meta
    : {};
  if (nodeId) snapshot._meta.current_node_id = nodeId;
  snapshot._meta.active_branch = targetBranch;
  for (const key of ['_story_direction', '_agent_story_plan']) {
    if (!snapshot[key] || typeof snapshot[key] !== 'object' || Array.isArray(snapshot[key])) continue;
    if (currentActive && snapshot[key].branchId === currentActive) snapshot[key].branchId = targetBranch;
  }
  return snapshot;
}

export function remapNodeRuntimeBranch(node, branchId) {
  const next = { ...node, branch_id: branchId };
  if (isCompressedTimelineNode(node) || !node?.state_snapshot || typeof node.state_snapshot !== 'object' || Array.isArray(node.state_snapshot)) {
    return next;
  }
  const snapshot = deepClone(node.state_snapshot);
  snapshot._meta = snapshot._meta && typeof snapshot._meta === 'object' && !Array.isArray(snapshot._meta)
    ? snapshot._meta
    : {};
  snapshot._meta.current_node_id = node.id;
  snapshot._meta.active_branch = branchId;
  for (const key of ['_story_direction', '_agent_story_plan']) {
    if (!snapshot[key] || typeof snapshot[key] !== 'object' || Array.isArray(snapshot[key])) continue;
    if (snapshot[key].branchId === node.branch_id) snapshot[key].branchId = branchId;
  }
  next.state_snapshot = snapshot;
  return next;
}

export function timelineStoryState(snapshot = {}) {
  return {
    direction: deepClone(snapshot?._story_direction ?? null),
    plan: deepClone(snapshot?._agent_story_plan ?? null),
    invalidated: snapshot?._agent_story_plan_invalidated === true
  };
}

export function staleStoryPersistence(message, details = null) {
  const error = new Error(message);
  error.code = 'LINGXI_PROPOSAL_STALE';
  if (details) error.details = details;
  return error;
}

export function maintenanceTimelineImpact(parentNode, activeBranchId) {
  const parentNodeId = String(parentNode?.id || '');
  const branchId = String(activeBranchId || 'branch_main');
  return {
    schema: LINGXI_TIMELINE_IMPACT_SCHEMA,
    operation: 'create-maintenance-checkpoint',
    parentNodeId,
    activeBranchId: branchId,
    createsIfBranch: false,
    createsTurn: false,
    updatesNode: true,
    branchName: null
  };
}

export function assertMaintenanceTimelineImpact(expected, actual) {
  const valid = expected
    && typeof expected === 'object'
    && !Array.isArray(expected)
    && expected.schema === actual.schema
    && expected.operation === actual.operation
    && expected.parentNodeId === actual.parentNodeId
    && expected.activeBranchId === actual.activeBranchId
    && expected.createsIfBranch === actual.createsIfBranch
    && expected.createsTurn === actual.createsTurn
    && expected.updatesNode === actual.updatesNode
    && expected.branchName === actual.branchName;
  if (valid) return;
  const error = new Error('时间线影响已变化，原批准提案不再适用');
  error.code = 'LINGXI_PROPOSAL_STALE';
  error.details = { expected, actual };
  throw error;
}

export function buildIllustrationMedia(nodeId, imageContract = null) {
  return {
    illustration: {
      contract_id: imageContract ? `turn:${nodeId}:visual-contract:v1` : null,
      contract: imageContract
        ? sanitizeTimelinePersistenceValue(imageContract, `timeline_node.${nodeId}.media.illustration.contract`)
        : null,
      selected_asset_id: null,
      version_group_id: `turn:${nodeId}:illustration`,
      binding_revision: 0,
      updated_at: Date.now()
    }
  };
}
