import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const bundledFile = 'dist/electron-main/proto.cjs';
const scalarTypes = [null, 'double', 'float', 'int64', 'uint64', 'int32', 'fixed64', 'fixed32',
  'bool', 'string', null, null, 'bytes', 'uint32', 'sfixed32', 'sfixed64', 'sint32', 'sint64'];
const streamingKinds = ['unary', 'server', 'client', 'bidirectional'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function readAsarMember(asar, memberPath) {
  const headerSize = asar.readUInt32LE(4);
  const header = JSON.parse(asar.toString('utf8', 16, 16 + asar.readUInt32LE(12)));
  const member = memberPath.split('/').reduce((entry, part) => entry?.files?.[part], header);
  if (!member || member.unpacked || !/^\d+$/.test(member.offset) || !Number.isSafeInteger(member.size)) {
    throw new Error(`Missing packed file ${memberPath} in the desktop app archive.`);
  }
  const offset = 8 + headerSize + Number(member.offset);
  const end = offset + member.size;
  if (!Number.isSafeInteger(end) || end > asar.length) throw new Error(`Invalid entry for ${memberPath}.`);
  return asar.subarray(offset, end);
}

export function readDesktopApiInventory(appPath) {
  const contents = join(appPath, 'Contents');
  const version = execFileSync('/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleShortVersionString', join(contents, 'Info.plist')], { encoding: 'utf8' }).trim();
  const asar = readFileSync(join(contents, 'Resources', 'app.asar'));
  const proto = readAsarMember(asar, bundledFile);
  const module = { exports: {} };
  // Use only the descriptor bundle from a trusted installed app. The app itself
  // does not run and its Electron, filesystem, and network APIs are unavailable.
  runInNewContext(proto.toString('utf8'), { module, exports: module.exports, TextEncoder, TextDecoder },
    { filename: bundledFile, timeout: 5000 });

  const messages = {};
  const enums = {};
  function recordType(kind, descriptor) {
    if (kind === 'scalar' && scalarTypes[descriptor]) return scalarTypes[descriptor];
    if (kind === 'message') return recordMessage(descriptor).typeName;
    if (kind === 'enum') {
      const { typeName, values } = descriptor;
      if (!Object.hasOwn(enums, typeName)) {
        enums[typeName] = { typeName, values: values.map(({ name, no, localName }) => ({ name, no, localName })) };
      }
      return typeName;
    }
    throw new Error(`Unknown protobuf field type ${kind}: ${descriptor}.`);
  }
  function recordField(field) {
    const { no: number, name: protoName, jsonName, localName, kind, opt: optional,
      req: required, repeated, oneof } = field;
    const entry = { number, protoName, jsonName, localName, kind, optional, required, repeated,
      ...(oneof && { oneof: oneof.localName }) };
    if (kind === 'map') {
      return { ...entry, keyType: recordType('scalar', field.K), valueKind: field.V.kind,
        valueType: recordType(field.V.kind, field.V.T) };
    }
    return { ...entry, type: recordType(kind, field.T) };
  }
  function recordMessage(descriptor) {
    const { typeName } = descriptor;
    if (!Object.hasOwn(messages, typeName)) {
      const message = { typeName, fields: [] };
      messages[typeName] = message;
      message.fields = descriptor.fields.list().map(recordField);
    }
    return messages[typeName];
  }
  const services = Object.entries(module.exports)
    .filter(([, descriptor]) => descriptor?.typeName && descriptor.methods)
    .map(([exportName, { typeName, methods }]) => ({
      exportName, typeName,
      methods: Object.entries(methods).map(([jsName, { name, kind, I, O }]) => {
        const streaming = streamingKinds[kind];
        if (!streaming) throw new Error(`Unknown streaming mode ${kind} for ${typeName}.${name}.`);
        const input = recordMessage(I);
        const output = recordMessage(O);
        return { jsName, name, path: `/${typeName}/${name}`, kind, streaming,
          inputType: input.typeName, outputType: output.typeName, inputFields: input.fields, outputFields: output.fields };
      }),
    }));
  if (!services.some(service => service.typeName === 'aiserver.v1.GrokBotService')) {
    throw new Error('The desktop bundle did not export GrokBotService descriptors.');
  }
  return { generatedAt: new Date().toISOString(), version, asarSha256: sha256(asar), protoSha256: sha256(proto),
    services, messages, enums };
}
