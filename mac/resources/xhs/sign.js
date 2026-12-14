function generateSecuritySignature(apiPath, requestData, config) {
    config = config || {};
    console.log('apiPath', apiPath)
    console.log('requestData (raw):', requestData)

    // 站点签的是「它实际发出的 body 字符串」：material = apiPath + body 原样。
    // 早期实现对 body 做 JSON.parse + 按键排序再 stringify，键序一变就与网关重算不一致
    // （用签名预言机量过：站点 x5 == md5(path + body 原样)）。这里保留原串，
    // 只额外解析一个副本用于 x4 的类型判断。
    var bodyType = '';
    if (requestData && String(requestData).trim() !== '') {
        bodyType = 'string';
        try {
            var parsedBody = JSON.parse(requestData);
            if (parsedBody !== null && typeof parsedBody === 'object') {
                bodyType = 'object';
            }
        } catch (e) {
            // 非 JSON：保持 string
        }
    } else {
        requestData = '';
    }
    // Base64 字符集（自定义）
    var base64Chars = [];
    var base64CharSet = "ZmserbBoHQtNP+wOcza/LpngG8yJq42KWYj0DSfdikx3VT16IlUAFM97hECvuRX5";
    for (var i = 0; i < base64CharSet.length; ++i) {
        base64Chars[i] = base64CharSet[i];
    }

    // 内联实现 encodeUtf8 方法
    function encodeUtf8(str) {
        var encoded = encodeURIComponent(str);
        var bytes = [];
        for (var idx = 0; idx < encoded.length; idx++) {
            var char = encoded.charAt(idx);
            if ("%" === char) {
                var hexValue = parseInt(
                    encoded.charAt(idx + 1) + encoded.charAt(idx + 2),
                    16
                );
                bytes.push(hexValue);
                idx += 2;
            } else {
                bytes.push(char.charCodeAt(0));
            }
        }
        return bytes;
    }

    // 内联实现 b64Encode 方法
    function b64Encode(bytes) {
        function tripletToBase64(triplet) {
            return (
                base64Chars[(triplet >> 18) & 63] +
                base64Chars[(triplet >> 12) & 63] +
                base64Chars[(triplet >> 6) & 63] +
                base64Chars[63 & triplet]
            );
        }

        function encodeChunk(byteArray, start, end) {
            var chunks = [];
            for (var idx = start; idx < end; idx += 3) {
                var triplet =
                    ((byteArray[idx] << 16) & 0xff0000) +
                    ((byteArray[idx + 1] << 8) & 65280) +
                    (255 & byteArray[idx + 2]);
                chunks.push(tripletToBase64(triplet));
            }
            return chunks.join("");
        }

        var length = bytes.length;
        var remainder = length % 3;
        var chunks = [];
        var maxChunkLength = 16383;

        for (
            var idx = 0, len = length - remainder;
            idx < len;
            idx += maxChunkLength
        ) {
            chunks.push(
                encodeChunk(
                    bytes,
                    idx,
                    idx + maxChunkLength > len ? len : idx + maxChunkLength
                )
            );
        }

        // 处理剩余字节
        if (remainder === 1) {
            var lastByte = bytes[length - 1];
            chunks.push(
                base64Chars[lastByte >> 2] + base64Chars[(lastByte << 4) & 63] + "=="
            );
        } else if (remainder === 2) {
            var lastTwo = (bytes[length - 2] << 8) + bytes[length - 1];
            chunks.push(
                base64Chars[lastTwo >> 10] +
                base64Chars[(lastTwo >> 4) & 63] +
                base64Chars[(lastTwo << 2) & 63] +
                "="
            );
        }

        return chunks.join("");
    }

    // 获取数据类型
    function getType(value) {
        if (value === undefined) return "undefined";
        if (value === null) return "object";
        return typeof value;
    }

    // 构建签名内容
    var toStringMethod =
        (typeof window !== "undefined" && window.toString) || Object.prototype.toString;
    var signatureContent = apiPath;

    // 判断 requestData 是否为对象或数组，进行字符串化处理
    if (
        "[object Object]" === toStringMethod.call(requestData) ||
        "[object Array]" === toStringMethod.call(requestData) ||
        (getType(requestData) === "object" && requestData !== null)
    ) {
        signatureContent += JSON.stringify(requestData);
    } else if (typeof requestData === "string") {
        signatureContent += requestData;
    }

    // 计算 MD5 哈希
    var contentHash;
    var apiPathHash;
    if (window.md5 && typeof window.md5 === "function") {
        contentHash = window.md5([signatureContent].join(""));
        apiPathHash = window.md5(apiPath);
    } else {
        // 如果没有提供 MD5，使用占位符（实际使用时需要提供）
        contentHash = "placeholder_md5_hash";
        apiPathHash = "placeholder_api_path_hash";
    }

    // 使用 mnsv2 生成加密签名
    var encryptedSignature;
    var mnsv2Fn = config.mnsv2 || (typeof window !== "undefined" && window.mnsv2);
    if (mnsv2Fn && typeof mnsv2Fn === "function") {
        console.log("----------------------", signatureContent);
        console.log("======================", contentHash);
        encryptedSignature = mnsv2Fn(signatureContent, contentHash, apiPathHash);
    } else {
        // 如果没有 mnsv2，使用占位符（实际使用时必须提供）
        encryptedSignature = "placeholder_encrypted_signature";
    }

    // Determine platform and version based on apiPath
    var platform = config.platform || "xhs-pc-web";
    var appVersion = config.appVersion || "4.4.3";
    var deviceType = config.deviceType || "Mac OS";

    if (apiPath.indexOf("/web_api/sns/v2/note") !== -1 ||
        apiPath.indexOf("/web_api/sns/capa/postgw/note/update") !== -1) {
        platform = "ugc";
        appVersion = "4.3.3";
    }

    // 构建签名载荷
    var signaturePayload = {
        x0: appVersion,
        x1: platform,
        x2: deviceType,
        x3: encryptedSignature,
        x4: bodyType,
        // V2（build 6.52.4+）：新增 x5 = md5(material)，与 mnsv2 用的是同一个 hash
        x5: contentHash,
    };

    // 生成最终签名：JSON -> UTF-8 编码 -> Base64 编码
    var jsonString = JSON.stringify(signaturePayload);
    var utf8Bytes = encodeUtf8(jsonString);
    var base64Result = b64Encode(utf8Bytes);

    return "XYS_" + base64Result;
}

// 🔧 新增：构建笔记数据并生成完整载荷的函数
function buildNotePayload(apiPath, noteData, config) {
    config = config || {};
    console.log('📝 [buildNotePayload] 开始构建笔记数据');
    console.log('   API Path:', apiPath);
    console.log('   原始数据:', noteData);

    try {
        // 1. 构建完整的载荷数据（使用与 ApiTestView 相同的逻辑）
        let payload = buildCompletePayload(noteData);

        console.log('🔧 [buildNotePayload] 构建的载荷:', payload);

        // 2. 使用现有的签名生成逻辑
        let signature = generateSecuritySignature(apiPath, payload, config);

        console.log('✅ [buildNotePayload] 签名生成成功');

        // 3. 返回处理结果
        return {
            success: true,
            payload: payload,
            signature: signature,
            apiPath: apiPath,
            timestamp: Date.now()
        };

    } catch (error) {
        console.error('❌ [buildNotePayload] 构建失败:', error);
        return {
            success: false,
            error: error.message,
            apiPath: apiPath
        };
    }
}

// 构建完整的笔记载荷（模拟 ApiTestView 的数据结构）
function buildCompletePayload(noteData) {
    // 默认值设置（与 ApiTestView 的测试数据保持一致）
    const defaultPayload = {
        "common": {
            "type": noteData.type || "normal",
            "note_id": noteData.note_id || "",
            "source": "{\"type\":\"web\",\"ids\":\"\",\"extraInfo\":\"{\\\\\"subType\\\\\":\\\\\"official\\\\\",\\\\\"systemId\\\\\":\\\\\"web\\\\\"}\"}",
            "title": noteData.title || "测试笔记标题",
            "desc": noteData.desc || "测试笔记描述",
            "ats": noteData.ats || [],
            "hash_tag": noteData.hash_tag || [],
            "business_binds": "{\"version\":1,\"bizType\":0,\"noteOrderBind\":{},\"notePostTiming\":{},\"noteCollectionBind\":{\"id\":\"\"},\"noteSketchCollectionBind\":{\"id\":\"\"},\"coProduceBind\":{\"enable\":true},\"noteCopyBind\":{\"copyable\":true},\"interactionPermissionBind\":{\"commentPermission\":0},\"optionRelationList\":[]}",
            "post_loc": {"subname": ""},
            "post_locs": [{"subname": ""}],
            "privacy_info": {"op_type": 1, "type": 1, "user_ids": []},
            "goods_info": noteData.goods_info || {},
            "metadata": noteData.metadata || "{\"history_id\":\"137688383063842917\",\"birth_place\":\"CN\"}",
            "biz_relations": noteData.biz_relations || [],
            "capa_trace_info": {
                "context_json": "{\"recommend_title\":{\"recommend_title_id\":\"-1\",\"is_use\":3,\"used_index\":-1},\"recommendTitle\":[],\"recommend_topics\":{\"used\":[{\"id\":\"5be599d2bdc8eb0001d5ca73\",\"name\":\"职场日常\"},{\"id\":\"5be6f604db601f0001f98c11\",\"name\":\"编程\"},{\"id\":\"5bf54ae0e1921600011295f8\",\"name\":\"程序员\"},{\"id\":\"5d6b7cdb000000000103e136\",\"name\":\"AI\"}]}}"
            }
        },
        "image_info": null,
        "video_info": null
    };

    // 处理图片数据
    if (noteData.images_list && Array.isArray(noteData.images_list) && noteData.images_list.length > 0) {
        let images = noteData.images_list.map(img => ({
            "file_id": img.file_id || "",
            "width": img.width || 1080,
            "height": img.height || 1440,
            "metadata": {"source": -1},
            "stickers": {"version": 2, "floating": []},
            "extra_info_json": "{\"mimeType\":\"image/jpeg\"}"
        }));
        defaultPayload.image_info = {"images": images};
    }

    // 处理视频数据
    if (noteData.type === "video" && noteData.video) {
        defaultPayload.video_info = noteData.video_info || null;
    }

    // 使用 JSON.stringify 确保正确的 JSON 格式和键顺序
    return JSON.stringify(defaultPayload);
}

// 🔧 新增：直接构建 updateNote 载荷的函数（根据 TypeScript 逻辑修复）
function buildUpdateNotePayload(noteData) {
    console.log('📝 [buildUpdateNotePayload] 开始构建 updateNote 载荷');
    console.log('   原始数据:', noteData);

    try {
        const noteId = noteData.note_id || noteData.id || '';
        
        // 构建 source（从 label_map 提取，如果没有则使用默认值）
        const sourceType = (noteData.label_map && noteData.label_map.sourceType) || 'web';
        const sourceSubType = (noteData.label_map && noteData.label_map.sourceSubType) || 'official';
        const source = JSON.stringify({
            type: sourceType,
            ids: '',
            extraInfo: JSON.stringify({
                subType: sourceSubType,
                systemId: 'web'
            })
        });

        // 构建 hash_tag（确保格式正确）
        const hashTag = (noteData.hash_tag || []).map(tag => ({
            id: tag.id || '',
            name: tag.name || '',
            link: tag.link || '',
            type: tag.type || 'topic'
        }));

        // 构建 business_binds（修复 JSON 字符串）
        const businessBinds = JSON.stringify({
            version: 1,
            bizType: 0,
            noteOrderBind: {},
            notePostTiming: {},
            noteCollectionBind: { id: '' },
            noteSketchCollectionBind: { id: '' },
            coProduceBind: { enable: true },
            noteCopyBind: { copyable: true },
            interactionPermissionBind: { commentPermission: 0 },
            optionRelationList: []
        });

        // 构建 metadata（优先使用 metadata_str，否则从 metadata 对象构建）
        let metadata;
        if (noteData.metadata_str) {
            metadata = noteData.metadata_str;
        } else if (noteData.metadata) {
            if (typeof noteData.metadata === 'string') {
                metadata = noteData.metadata;
            } else {
                metadata = JSON.stringify({
                    history_id: noteData.metadata.history_id || '',
                    birth_place: noteData.metadata.birth_place || 'CN'
                });
            }
        } else {
            metadata = JSON.stringify({ birth_place: 'CN' });
        }

        // 构建 capa_trace_info（包含 recommend_topics）
        let capaTraceInfo;
        const recommendTopicsUsed = hashTag.map(tag => ({
            id: tag.id,
            name: tag.name
        }));

        if (noteData.capa_trace_info && noteData.capa_trace_info.context_json) {
            try {
                const existingContext = JSON.parse(noteData.capa_trace_info.context_json);
                capaTraceInfo = {
                    context_json: JSON.stringify({
                        ...existingContext,
                        recommend_topics: {
                            used: recommendTopicsUsed
                        }
                    })
                };
            } catch (e) {
                // 如果解析失败，使用默认值
                capaTraceInfo = {
                    context_json: JSON.stringify({
                        recommend_title: {
                            recommend_title_id: '-1',
                            is_use: 3,
                            used_index: -1
                        },
                        recommendTitle: [],
                        recommend_topics: {
                            used: recommendTopicsUsed
                        }
                    })
                };
            }
        } else {
            capaTraceInfo = {
                context_json: JSON.stringify({
                    recommend_title: {
                        recommend_title_id: '-1',
                        is_use: 3,
                        used_index: -1
                    },
                    recommendTitle: [],
                    recommend_topics: {
                        used: recommendTopicsUsed
                    }
                })
            };
        }

        // 构建 privacy_info（从 privacy 对象获取）
        const privacyType = (noteData.privacy && noteData.privacy.type) || 0;
        const privacyInfo = {
            op_type: 1,
            type: privacyType,
            user_ids: []
        };

        // 构建 post_locs（从数据中获取）
        const postLocs = noteData.post_locs || [{ subname: '' }];
        const postLoc = postLocs[0] || { subname: '' };

        // 构建请求体
        const payload = {
            common: {
                type: noteData.type || 'normal',
                note_id: noteId,
                source: source,
                title: noteData.title || '',
                desc: noteData.desc || '',
                ats: noteData.ats || [],
                hash_tag: hashTag,
                business_binds: businessBinds,
                post_loc: postLoc,
                post_locs: postLocs,
                privacy_info: privacyInfo,
                goods_info: noteData.goods_info || {},
                metadata: metadata,
                biz_relations: noteData.biz_relations || [],
                capa_trace_info: capaTraceInfo
            },
            image_info: buildImageInfo(noteData),
            video_info: buildVideoInfo(noteData)
        };

        const payloadString = JSON.stringify(payload);
        console.log('✅ [buildUpdateNotePayload] 载荷构建成功');
        return payloadString;

    } catch (error) {
        console.error('❌ [buildUpdateNotePayload] 构建失败:', error);
        throw error;
    }
}

// 构建图片信息（修复字段映射：fileid -> file_id）
function buildImageInfo(noteData) {
    if (noteData.images_list && Array.isArray(noteData.images_list) && noteData.images_list.length > 0) {
        const images = noteData.images_list.map(img => ({
            file_id: img.fileid || img.file_id || '',
            width: img.width || 1080,
            height: img.height || 1440,
            metadata: img.metadata || { source: -1 },
            stickers: img.stickers || { version: 2, floating: [] },
            extra_info_json: img.extra_info_json || JSON.stringify({ mimeType: 'image/png' })
        }));
        return { images: images };
    }
    return null;
}

// 构建视频信息
function buildVideoInfo(noteData) {
    if (noteData.type === "video" && noteData.video_info) {
        return noteData.video_info;
    }
    return null;
}

function normalizeCreateTopics(rawTags) {
    const seen = new Set();
    const normalized = [];

    (rawTags || []).forEach(tag => {
        const name = String((tag && tag.name) || '').trim();
        if (!name) return;

        const id = String((tag && tag.id) || '').trim();
        const key = (id || name).toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);

        normalized.push({
            id: id,
            name: name,
            link: (tag && tag.link) || '',
            type: (tag && tag.type) || 'topic'
        });
    });

    return normalized;
}

function descContainsTopic(desc, topicName) {
    const name = String(topicName || '').trim();
    if (!name) return true;
    return desc.indexOf('#' + name + '[话题]#') !== -1 || desc.indexOf('#' + name + '#') !== -1;
}

function appendMissingTopicTags(desc, hashTag) {
    const finalDesc = desc || '';
    const topicTags = (hashTag || [])
        .filter(tag => !descContainsTopic(finalDesc, tag.name))
        .map(tag => '#' + tag.name + '[话题]#')
        .filter(tag => tag !== '#[话题]#');

    if (!topicTags.length) return finalDesc;
    return finalDesc ? finalDesc + '\n' + topicTags.join(' ') : topicTags.join(' ');
}

// 🔧 新增：构建 createNote 载荷的函数（对应 /web_api/sns/v2/note 接口）
function buildCreateNotePayload(noteData) {
    console.log('📝 [buildCreateNotePayload] 开始构建 createNote 载荷');
    console.log('   原始数据:', noteData);

    try {
        // 构建 source
        const source = JSON.stringify({
            type: 'web',
            ids: '',
            extraInfo: JSON.stringify({
                subType: 'official',
                systemId: 'web'
            })
        });

        // 构建 business_binds
        const postTime = noteData.postTime || '';
        const businessBinds = JSON.stringify({
            version: 1,
            noteId: 0,
            bizType: 0,
            noteOrderBind: {},
            notePostTiming: { postTime: postTime },
            noteCollectionBind: { id: '' },
            noteSketchCollectionBind: { id: '' },
            coProduceBind: { enable: true },
            noteCopyBind: { copyable: true },
            interactionPermissionBind: { commentPermission: 0 },
            optionRelationList: []
        });

        // 构建 hash_tag（确保格式正确）
        const hashTag = normalizeCreateTopics(noteData.hash_tag || noteData.topics || []);

        // 处理 desc，只添加正文里尚不存在的话题标签
        const finalDesc = appendMissingTopicTags(noteData.desc || '', hashTag);

        // 构建 capa_trace_info
        const capaTraceInfo = {
            contextJson: JSON.stringify({
                recommend_title: {
                    recommend_title_id: '',
                    is_use: 3,
                    used_index: -1
                },
                recommendTitle: [],
                recommend_topics: {
                    used: []
                }
            })
        };

        // 构建 privacy_info
        const isPrivate = noteData.isPrivate || false;
        const privacyInfo = {
            op_type: 1,
            type: isPrivate ? 1 : 0,
            user_ids: []
        };

        // 构建 common
        const common = {
            type: noteData.type || 'normal',
            title: noteData.title || '',
            note_id: '',
            source: source,
            desc: finalDesc,
            ats: noteData.ats || [],
            hash_tag: hashTag,
            business_binds: businessBinds,
            privacy_info: privacyInfo,
            goods_info: noteData.goods_info || {},
            biz_relations: noteData.biz_relations || [],
            capa_trace_info: capaTraceInfo
        };

        // 构建请求体
        const payload = {
            common: common,
            image_info: buildCreateImageInfo(noteData),
            video_info: buildCreateVideoInfo(noteData)
        };

        const payloadString = JSON.stringify(payload);
        console.log('✅ [buildCreateNotePayload] 载荷构建成功');
        console.log('   payload:', payloadString);
        return payloadString;

    } catch (error) {
        console.error('❌ [buildCreateNotePayload] 构建失败:', error);
        throw error;
    }
}

// 构建创建笔记的图片信息
function buildCreateImageInfo(noteData) {
    if (noteData.image_info) {
        return noteData.image_info;
    }
    if (noteData.images && Array.isArray(noteData.images) && noteData.images.length > 0) {
        const images = noteData.images.map(img => ({
            file_id: img.file_id || img.fileId || '',
            width: img.width || 1080,
            height: img.height || 1440,
            metadata: img.metadata || { source: -1 },
            stickers: img.stickers || { version: 2, floating: [] },
            extra_info_json: img.extra_info_json || JSON.stringify({ mimeType: 'image/jpeg' })
        }));
        return { images: images };
    }
    return {};
}

// 构建创建笔记的视频信息
function buildCreateVideoInfo(noteData) {
    if (noteData.video_info) {
        return noteData.video_info;
    }
    if (noteData.type === 'video' && noteData.videoFileId) {
        const coverInfo = {
            file_id: noteData.coverFileId || '',
            frame: {
                ts: 0,
                is_user_select: false,
                is_upload: true
            }
        };
        return {
            file_id: noteData.videoFileId,
            timelines: [],
            cover: coverInfo,
            chapters: [],
            chapter_sync_text: false,
            entrance: 'web'
        };
    }
    return null;
}

// 挂载到 window
if (typeof window !== 'undefined') {
    window.signv2 = generateSecuritySignature;
  // ===== x-s-common（签名组装的一部分）=====
  // 复刻原生 Swift/Dart 的 buildWebCommonPayloadString：让签名逻辑整体留在 JS，
  // 站点改字段时只更新云端 JS 即可，不用发版。字段顺序/命名与原生一致。
  // 自带一份 encodeUtf8 / 自定义 base64（原文件里那两个嵌在 generateSecuritySignature 内）
  var XHS_COMMON_ALPHABET =
    'ZmserbBoHQtNP+wOcza/LpngG8yJq42KWYj0DSfdikx3VT16IlUAFM97hECvuRX5';

  function xhsCommonUtf8(str) {
    var encoded = encodeURIComponent(str);
    var bytes = [];
    for (var i = 0; i < encoded.length; i++) {
      var c = encoded.charAt(i);
      if (c === '%') {
        bytes.push(parseInt(encoded.substr(i + 1, 2), 16));
        i += 2;
      } else {
        bytes.push(c.charCodeAt(0));
      }
    }
    return bytes;
  }

  function xhsCommonBase64(bytes) {
    var chars = XHS_COMMON_ALPHABET;
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < bytes.length ? bytes[i + 1] : null;
      var b2 = i + 2 < bytes.length ? bytes[i + 2] : null;
      out += chars[b0 >> 2];
      out += chars[((b0 & 3) << 4) | (b1 === null ? 0 : b1 >> 4)];
      out += b1 === null ? '=' : chars[((b1 & 15) << 2) | (b2 === null ? 0 : b2 >> 6)];
      out += b2 === null ? '=' : chars[b2 & 63];
    }
    return out;
  }

  // 复刻原生 _mrc：UTF-16 codeUnits、最多前 57 个字符、标准反射表、
  // 返回有符号 32 位（负数照写）。表在运行时生成，与原生那张常量表一致。
  var XHS_COMMON_CRC_TABLE = (function () {
    var t = [];
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      t[n] = c >>> 0;
    }
    return t;
  })();

  function xhsCommonCrc32(str) {
    var o = 0xffffffff;
    var len = Math.min(57, str.length);
    for (var n = 0; n < len; n++) {
      var charCode = str.charCodeAt(n);
      var index = ((o & 0xff) ^ charCode) & 0xff;
      o = (XHS_COMMON_CRC_TABLE[index] ^ (o >>> 8)) >>> 0;
    }
    var value = (o ^ 0xffffffff) >>> 0;
    return value >= 0x80000000 ? value - 0x100000000 : value;
  }

  function xhsCommon(a1, context, config) {
    config = config || {};
    context = context || {};
    var x6 = config.x6 || '';
    var x7 = config.x7 || '';
    var x8 = context.b1 || '';
    var packet = {
      s0: config.s0 || 1,
      s1: '',
      x0: context.b1b1 ? context.b1b1 : '1',
      x1: config.appVersion || '4.4.3',
      x2: config.deviceType || 'Mac OS',
      x3: config.platform || 'xhs-pc-web',
      x4: config.buildVersion || '6.52.7',
      x5: a1,
      x6: x6,
      x7: x7,
      // 现网桌面端不在 x-s-common 放 b1（抓包实测 x8=null）；x8 非空且过长会被网关判非法(406)
      x8: (x8 && String(x8).length > 0 && String(x8).length < 200) ? x8 : null,
      x9: xhsCommonCrc32(x6 + x7 + ((x8 && String(x8).length > 0 && String(x8).length < 200) ? x8 : null)),
      // 站点用 sessionStorage 自增计数（服务端据此检测签名调用频率异常）
      x10: (window.__xhsCommonSigCount = (window.__xhsCommonSigCount || 0) + 1),
      x11: 'normal',
      x12: (context.dsllt || '') + ';' + (context.dsl || '')
    };
    return xhsCommonBase64(xhsCommonUtf8(JSON.stringify(packet)));
  }


    window.xhsCommon = xhsCommon;


    window.buildNotePayload = buildNotePayload;
    window.buildUpdateNotePayload = buildUpdateNotePayload;
    window.buildCreateNotePayload = buildCreateNotePayload;
}
