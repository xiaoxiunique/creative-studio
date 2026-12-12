// 多音字与专名发音适配模块：将「字幕原文」与「TTS 发声文本」解耦。
//
// 1. 行内显式覆盖语法：在台词中写 `{{原字|读法}}`，例如 `{{茜茜|西西}}公主`、`{{没收|没，收}}回来`。
//    - 字幕、S.cue()、copy-qc 看到的是 stripPronunciation() 后的干净原文（`茜茜公主`）
//    - TTS（lib/voice.mjs / kits/*/measure.mjs）拿到的是 toSpeakText() 后的发声文本（`西西公主`）
// 2. 自动纠偏词典（AUTO_FIX）：仅收录「TTS 高概率读错 + 语境无歧义 + 同声调无歧义同音字」的词条
//    （包含全占说实测翻车项：茜茜、秘鲁、阿房宫、着陆、占卜、供给、削弱、削减、强迫、没收回 等）。
// 3. 项目级配置：项目根目录可选建 pronunciation.json：
//      { "map": { "某词": "同音读法" }, "ok": ["已听检确认读对的词"] }
// 4. 高危待核对词库（REVIEW_RULES）：依赖语境或无完美同声调同音字的多音字（如 一模一样/模样/字模/卡脖子/当成/穿着/大夫 等），
//    不盲目替换，由 tools/polyphone-qc.mjs 标出供听检或手工用 {{原字|读法}} 覆盖。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const INLINE_RE = /\{\{([^|{}]+)\|([^{}]+)\}\}/g;

// 确定读错 + 无歧义 + 声母韵母声调精准一致的自动纠偏词条（按长度降序应用，避免短词抢先截断长词）
export const AUTO_FIX = [
  // ---- 全占说真实音频亲耳实测确认读错项 ----
  { word: '茜茜', speak: '西西', pinyin: 'xī xī', wrong: 'qiàn qiàn / xī xiān', reason: '全占说实测读错（观众评论两次指出）' },
  { word: '秘鲁', speak: '必鲁', pinyin: 'bì lǔ', wrong: 'mì lǔ', reason: '全占说实测读成 mì lǔ（全系列出现 32 次）' },
  { word: '阿房宫', speak: '婀旁宫', pinyin: 'ē páng gōng', wrong: 'ē fáng gōng', reason: '全占说实测读成 ē fáng gōng' },
  { word: '没收回', speak: '没，收回', pinyin: 'méi shōu huí', wrong: 'mò shōu huí', reason: '全占说实测分词误把「没/收回」读成 mò shōu' },
  { word: '没收到', speak: '没，收到', pinyin: 'méi shōu dào', wrong: 'mò shōu dào', reason: '分词易误把「没/收到」读成 mò shōu' },
  { word: '没收一分', speak: '没，收一分', pinyin: 'méi shōu yī fēn', wrong: 'mò shōu yī fēn', reason: '全占说 1219-5 实测把「没收一分钱」读成 mò shōu' },
  { word: '没收钱', speak: '没，收钱', pinyin: 'méi shōu qián', wrong: 'mò shōu qián', reason: '分词易误把「没/收钱」读成 mò shōu' },
  { word: '没收费', speak: '没，收费', pinyin: 'méi shōu fèi', wrong: 'mò shōu fèi', reason: '分词易误把「没/收费」读成 mò shōu' },
  { word: '着陆器', speak: '卓陆器', pinyin: 'zhuó lù qì', wrong: 'zháo lù qì', reason: '全占说 0106-4 实测读成 zháo lù qì' },
  { word: '占卜', speak: '占补', pinyin: 'zhān bǔ', wrong: 'zhān pǔ', reason: '全占说实测「卜」读成 pǔ' },
  { word: '削弱', speak: '薛弱', pinyin: 'xuē ruò', wrong: 'xiāo ruò', reason: '全占说实测读成 xiāo ruò' },
  { word: '削减', speak: '薛减', pinyin: 'xuē jiǎn', wrong: 'xiāo jiǎn', reason: '全占说实测读成 xiāo jiǎn' },
  { word: '剥削', speak: '剥薛', pinyin: 'bō xuē', wrong: 'bō xiāo', reason: 'TTS 易读成 bō xiāo' },
  { word: '强迫', speak: '抢迫', pinyin: 'qiǎng pò', wrong: 'qiáng pò', reason: '全占说实测读成 qiáng pò' },

  // ---- 历史/地理/专有名词高危确定纠偏（声调完全一致）----
  { word: '吐蕃', speak: '土播', pinyin: 'tǔ bō', wrong: 'tǔ fān', reason: '历史政权名古音 tǔ bō' },
  { word: '单于', speak: '禅于', pinyin: 'chán yú', wrong: 'dān yú', reason: '匈奴首领称号读 chán yú' },
  { word: '冒顿', speak: '墨毒', pinyin: 'mò dú', wrong: 'mào dùn', reason: '匈奴单于名读 mò dú' },
  { word: '大月氏', speak: '大肉支', pinyin: 'dà ròu zhī', wrong: 'dà yuè shì', reason: '古西域民族名读 dà ròu zhī' },
  { word: '大宛', speak: '大渊', pinyin: 'dà yuān', wrong: 'dà wǎn', reason: '古西域国名读 dà yuān' },
  { word: '龟兹', speak: '秋瓷', pinyin: 'qiū cí', wrong: 'guī zī', reason: '古西域国名读 qiū cí' },
  { word: '高句丽', speak: '高勾丽', pinyin: 'gāo gōu lí', wrong: 'gāo jù lì', reason: '古国名读 gāo gōu lí' },
  { word: '吐谷浑', speak: '土玉魂', pinyin: 'tǔ yù hún', wrong: 'tǔ gǔ hún', reason: '古政权名读 tǔ yù hún' },
  { word: '尉迟', speak: '玉池', pinyin: 'yù chí', wrong: 'wèi chí', reason: '复姓读 yù chí' },
  { word: '身毒', speak: '渊毒', pinyin: 'yuān dú', wrong: 'shēn dú', reason: '古印度译名读 yuān dú' },
  { word: '会稽', speak: '快机', pinyin: 'kuài jī', wrong: 'huì jī', reason: '古地名读 kuài jī' },
  { word: '番禺', speak: '潘于', pinyin: 'pān yú', wrong: 'fān yú', reason: '地名读 pān yú' },
  { word: '六安', speak: '陆安', pinyin: 'lù ān', wrong: 'liù ān', reason: '地名读 lù ān' },
  { word: '蚌埠', speak: '蹦布', pinyin: 'bèng bù', wrong: 'bàng bù', reason: '地名读 bèng bù' },
  { word: '洪洞', speak: '红铜', pinyin: 'hóng tóng', wrong: 'hóng dòng', reason: '山西地名读 hóng tóng' },
  { word: '百色', speak: '博色', pinyin: 'bó sè', wrong: 'bǎi sè', reason: '广西地名读 bó sè' },
  { word: '铅山', speak: '延山', pinyin: 'yán shān', wrong: 'qiān shān', reason: '江西地名读 yán shān' },
  { word: '蔚县', speak: '玉县', pinyin: 'yù xiàn', wrong: 'wèi xiàn', reason: '河北地名读 yù xiàn' },
  { word: '大埔', speak: '大布', pinyin: 'dà bù', wrong: 'dà pǔ', reason: '广东/香港地名读 dà bù' },
  { word: '歙县', speak: '社县', pinyin: 'shè xiàn', wrong: 'xī xiàn', reason: '安徽地名读 shè xiàn' },
  { word: '荥阳', speak: '行阳', pinyin: 'xíng yáng', wrong: 'yíng yáng', reason: '河南地名读 xíng yáng' },
  { word: '渑池', speak: '免池', pinyin: 'miǎn chí', wrong: 'shéng chí', reason: '河南地名读 miǎn chí' },
  { word: '犍为', speak: '钱为', pinyin: 'qián wéi', wrong: 'jiān wéi', reason: '四川地名读 qián wéi' },
  { word: '鸭绿江', speak: '鸭路江', pinyin: 'yā lù jiāng', wrong: 'yā lǜ jiāng', reason: '江名读 yā lù jiāng' },
  { word: '绿林', speak: '路林', pinyin: 'lù lín', wrong: 'lǜ lín', reason: '绿林好汉/绿林军读 lù lín' },

  // ---- 书面/成语高危确定纠偏（声调完全一致）----
  { word: '禅让', speak: '善让', pinyin: 'shàn ràng', wrong: 'chán ràng', reason: '帝位禅让读 shàn ràng' },
  { word: '封禅', speak: '封善', pinyin: 'fēng shàn', wrong: 'fēng chán', reason: '泰山封禅读 fēng shàn' },
  { word: '稽首', speak: '起手', pinyin: 'qǐ shǒu', wrong: 'jī shǒu', reason: '古礼读 qǐ shǒu' },
  { word: '押解', speak: '押界', pinyin: 'yā jiè', wrong: 'yā jiě', reason: '押送犯人读 yā jiè' },
  { word: '解送', speak: '界送', pinyin: 'jiè sòng', wrong: 'jiě sòng', reason: '解送犯人/财物读 jiè sòng' },
  { word: '浑身解数', speak: '浑身谢数', pinyin: 'hún shēn xiè shù', wrong: 'jiě shù', reason: '成语读 xiè shù' },
  { word: '重创', speak: '重窗', pinyin: 'zhòng chuāng', wrong: 'chóng chuàng', reason: '严重创伤读 zhòng chuāng' },
  { word: '血泊', speak: '血坡', pinyin: 'xuè pō', wrong: 'xuè bó', reason: '读 xuè pō' },
  { word: '梁山泊', speak: '梁山坡', pinyin: 'liáng shān pō', wrong: 'liáng shān bó', reason: '地名读 liáng shān pō' },
  { word: '炮制', speak: '袍制', pinyin: 'páo zhì', wrong: 'pào zhì', reason: '如法炮制读 páo zhì' },
  { word: '炮烙', speak: '袍落', pinyin: 'páo luò', wrong: 'pào lào', reason: '古刑罚读 páo luò' },
  { word: '埋怨', speak: '蛮怨', pinyin: 'mán yuàn', wrong: 'mái yuàn', reason: '读 mán yuàn' },
  { word: '道行', speak: '道恒', pinyin: 'dào héng', wrong: 'dào xíng', reason: '修为道行读 dào héng', exclude: /道行政|道行车|道行进|道行军|道行道|道行凶/ },
  { word: '症结', speak: '争结', pinyin: 'zhēng jié', wrong: 'zhèng jié', reason: '问题症结读 zhēng jié' },
  { word: '纤夫', speak: '欠夫', pinyin: 'qiàn fū', wrong: 'xiān fū', reason: '拉船纤夫读 qiàn fū' },
  { word: '拉纤', speak: '拉欠', pinyin: 'lā qiàn', wrong: 'lā xiān', reason: '拉船纤读 lā qiàn' },
  { word: '一叶扁舟', speak: '一叶篇舟', pinyin: 'yī yè piān zhōu', wrong: 'biǎn zhōu', reason: '成语读 piān zhōu' },
  { word: '自怨自艾', speak: '自怨自意', pinyin: 'zì yuàn zì yì', wrong: 'zì ài', reason: '成语读 zì yì' },
  { word: '殷红', speak: '烟红', pinyin: 'yān hóng', wrong: 'yīn hóng', reason: '暗红读 yān hóng' },
  { word: '星宿', speak: '星秀', pinyin: 'xīng xiù', wrong: 'xīng sù', reason: '天文星宿读 xīng xiù' },
].sort((a, b) => b.word.length - a.word.length);

// 依赖语境或无完美同声调同音字的高危多音词（polyphone-qc 提醒人工听检或按语境用 {{原字|读法}} 覆盖）
export const REVIEW_RULES = [
  // 全占说实测读错但无完美同声调替代字（高危！）
  { word: '一模一样', pinyin: 'yī mú yī yàng', wrong: 'yī mó yī yàng', severity: 'high', tip: '全占说实测读成 mó；无完美二声同音字，建议听检或改写口语说法（如「完全一样」）' },
  { word: '模样', pinyin: 'mú yàng', wrong: 'mó yàng', severity: 'high', tip: '全占说实测读成 mó；建议听检或口语改写（如「样子」）' },
  { word: '模子', pinyin: 'mú zi', wrong: 'mó zi', severity: 'high', tip: '全占说实测读成 mó；建议听检' },
  { word: '字模', pinyin: 'zì mú', wrong: 'zì mó', severity: 'high', tip: '全占说实测读成 mó；建议听检' },
  { word: '模具', pinyin: 'mú jù', wrong: 'mó jù', severity: 'high', tip: 'Fish 易读成 mó；建议听检' },
  { word: '卡脖子', pinyin: 'qiǎ bó zi', wrong: 'kǎ bó zi', severity: 'high', tip: '全占说实测读成 kǎ；建议听检或改写（如「掐脖子」「捏住咽喉」）' },
  { word: '当成', pinyin: 'dàng chéng', wrong: 'dāng chéng', severity: 'medium', tip: '全占说实测易读成一声 dāng，可听检或视需要写 {{当成|档成}}' },
  { word: '当作', pinyin: 'dàng zuò', wrong: 'dāng zuò', severity: 'medium', tip: '易读成一声 dāng，建议听检' },
  { word: '当真', pinyin: 'dàng zhēn', wrong: 'dāng zhēn', severity: 'medium', tip: '易读成一声 dāng，建议听检' },

  // 语境分词歧义高危项
  { word: '没收', pinyin: 'mò shōu（动词）/ méi shōu（没+收）', wrong: '分词错读', severity: 'high', exclude: /没收回|没收到|没收一分|没收钱|没收费/, tip: '若是「没有收…」请写 {{没收|没，收}}，若是没收财产确认读 mò shōu' },
  { word: '着手', pinyin: 'zhuó shǒu（开始做）/ zhe shǒu（着+手）', wrong: 'zháo shǒu 或分词误读', severity: 'high', exclude: /[戴拿握拉牵举揣背抱搭拍放按伸捏攥捂空]着手/, tip: '作「开始动手」时读 zhuó shǒu（可用 {{着手|卓手}}）；若是「X着/手…」确认轻声 zhe' },
  { word: '着陆', pinyin: 'zhuó lù', wrong: 'zháo lù', severity: 'medium', exclude: /着陆器/, tip: '确认读 zhuó lù（如读错可写 {{着陆|卓陆}}）' },
  { word: '供给', pinyin: 'gōng jǐ（供应）/ gòng gěi（供奉给）', wrong: 'gòng gěi / gōng jǐ 混读', severity: 'high', tip: '作「物资供应」读 gōng jǐ（可用 {{供给|公己}}）；作「供奉给神明」读 gòng gěi' },
  { word: '穿着', pinyin: 'chuān zhe（正穿）/ chuān zhuó（衣着）', wrong: '动词/名词混读', severity: 'medium', tip: '动词「穿着衣服」读 zhe，名词「穿着打扮」读 zhuó（可用 {{穿着|穿卓}}）' },
  { word: '外传', pinyin: 'wài zhuàn（书传）/ wài chuán（向外传）', wrong: '传记/传播混读', severity: 'medium', exclude: /海外传|向外传|往外传|对外传/, tip: '作传记读 zhuàn（{{外传|外撰}}），作「向外传播」读 chuán' },
  { word: '大夫', pinyin: 'dài fu（医生）/ dà fū（古代官职）', wrong: '官职与医生混读', severity: 'high', tip: '古代官职（如御史大夫）读 dà fū，医生读 dài fu（可用 {{大夫|代夫}}）' },
  { word: '便宜', pinyin: 'pián yi（价低）/ biàn yí（便利/自行斟酌）', wrong: '古今义混读', severity: 'medium', tip: '「便宜行事」读 biàn yí（{{便宜|便仪}}），价格低读 pián yi' },
  { word: '一行', pinyin: 'yī xíng（同行人）/ yī háng（行列）', wrong: 'xíng / háng 混读', severity: 'medium', tip: '「一行人」读 xíng，「一行字」读 háng' },
  { word: '重围', pinyin: 'chóng wéi', wrong: 'zhòng wéi', severity: 'high', tip: '层层包围读 chóng wéi（可用 {{重围|崇围}}）' },
  { word: '重洋', pinyin: 'chóng yáng', wrong: 'zhòng yáng', severity: 'high', tip: '远渡重洋读 chóng yáng（可用 {{重洋|崇洋}}）' },
  { word: '一语中的', pinyin: 'yī yǔ zhòng dì', wrong: 'zhōng de', severity: 'high', tip: '成语读 zhòng dì（可用 {{中的|仲地}}）' },
  { word: '可汗', pinyin: 'kè hán', wrong: 'kě hàn', severity: 'high', tip: '游牧首领读 kè hán（可用 {{可汗|克寒}}）' },
  { word: '华佗', pinyin: 'huà tuó', wrong: 'huá tuó', severity: 'high', tip: '姓华读 huà（可用 {{华佗|画佗}}）' },
  { word: '华山', pinyin: 'huà shān', wrong: 'huá shān', severity: 'high', tip: '山名读 huà（可用 {{华山|画山}}）' },
  { word: '朴正熙', pinyin: 'piáo zhèng xī', wrong: 'pǔ zhèng xī', severity: 'medium', tip: '韩国姓氏读 piáo（可用 {{朴|瓢}}）' },
  { word: '朴槿惠', pinyin: 'piáo jǐn huì', wrong: 'pǔ jǐn huì', severity: 'medium', tip: '韩国姓氏读 piáo（可用 {{朴|瓢}}）' },
  { word: '东莞', pinyin: 'dōng guǎn', wrong: 'dōng wǎn', severity: 'high', tip: '广东地名读 dōng guǎn（可用 {{东莞|东管}}）' },
  { word: '台州', pinyin: 'tāi zhōu', wrong: 'tái zhōu', severity: 'high', tip: '浙江地名读 tāi zhōu（可用 {{台州|胎州}}）' },
  { word: '丽水', pinyin: 'lí shuǐ', wrong: 'lì shuǐ', severity: 'high', tip: '浙江地名读 lí shuǐ（可用 {{丽水|梨水}}）' },
  { word: '曲阜', pinyin: 'qū fù', wrong: 'qǔ fù', severity: 'medium', tip: '山东地名读 qū fù' },
  { word: '爪哇', pinyin: 'zhǎo wā', wrong: 'zhuǎ wā', severity: 'high', tip: '印尼岛名读 zhǎo wā（可用 {{爪哇|找哇}}）' },
  { word: '弄堂', pinyin: 'lòng táng', wrong: 'nòng táng', severity: 'high', tip: '上海小巷读 lòng táng' },
  { word: '巷道', pinyin: 'hàng dào', wrong: 'xiàng dào', severity: 'high', tip: '矿井巷道读 hàng dào' },
  { word: '补给', pinyin: 'bǔ jǐ', wrong: 'bǔ gěi', severity: 'medium', tip: '确认读 bǔ jǐ（如读错可写 {{补给|补己}}）' },
  { word: '配给', pinyin: 'pèi jǐ', wrong: 'pèi gěi', severity: 'medium', tip: '确认读 pèi jǐ（如读错可写 {{配给|配己}}）' },
  { word: '自给自足', pinyin: 'zì jǐ zì zú', wrong: 'zì gěi', severity: 'medium', tip: '确认读 zì jǐ（如读错可写 {{自给|自己}}）' },
  { word: '给予', pinyin: 'jǐ yǔ', wrong: 'gěi yǔ', severity: 'medium', tip: '确认读 jǐ yǔ（如读错可写 {{给予|己予}}）' },
  { word: '游说', pinyin: 'yóu shuì', wrong: 'yóu shuō', severity: 'medium', tip: '确认读 yóu shuì（如读错可写 {{游说|游税}}）' },
  { word: '说客', pinyin: 'shuì kè', wrong: 'shuō kè', severity: 'high', tip: '确认读 shuì kè（如读错可写 {{说客|税客}}）' },
  { word: '地壳', pinyin: 'dì qiào', wrong: 'dì ké', severity: 'medium', tip: '确认读 dì qiào（如读错可写 {{地壳|地窍}}）' },
  { word: '甲壳', pinyin: 'jiǎ qiào', wrong: 'jiǎ ké', severity: 'medium', tip: '确认读 jiǎ qiào（如读错可写 {{甲壳|甲窍}}）' },
  { word: '金蝉脱壳', pinyin: 'tuō qiào', wrong: 'tuō ké', severity: 'medium', tip: '确认读 tuō qiào（如读错可写 {{脱壳|脱窍}}）' },
  { word: '关卡', pinyin: 'guān qiǎ', wrong: 'guān kǎ', severity: 'medium', tip: '确认读 guān qiǎ' },
  { word: '哨卡', pinyin: 'shào qiǎ', wrong: 'shào kǎ', severity: 'medium', tip: '确认读 shào qiǎ' },
  { word: '传记', pinyin: 'zhuàn jì', wrong: 'chuán jì', severity: 'medium', tip: '确认读 zhuàn jì（如读错可写 {{传记|撰记}}）' },
  { word: '自传', pinyin: 'zì zhuàn', wrong: 'zì chuán', severity: 'medium', tip: '确认读 zì zhuàn（如读错可写 {{自传|自撰}}）' },
  { word: '列传', pinyin: 'liè zhuàn', wrong: 'liè chuán', severity: 'medium', tip: '确认读 liè zhuàn（如读错可写 {{列传|列撰}}）' },
  { word: '经传', pinyin: 'jīng zhuàn', wrong: 'jīng chuán', severity: 'medium', exclude: /已经传/, tip: '确认读 jīng zhuàn（如读错可写 {{经传|经撰}}）' },
  { word: '行长', pinyin: 'háng zhǎng', wrong: 'xíng zhǎng', severity: 'medium', tip: '确认读 háng zhǎng（如读错可写 {{行长|航长}}）' },
  { word: '压轴', pinyin: 'yā zhòu', wrong: 'yā zhóu', severity: 'medium', tip: '确认读 yā zhòu（如读错可写 {{压轴|压宙}}）' },
  { word: '露面', pinyin: 'lòu miàn', wrong: 'lù miàn', severity: 'medium', tip: '口语读 lòu miàn（如读错可写 {{露面|漏面}}）' },
  { word: '露马脚', pinyin: 'lòu mǎ jiǎo', wrong: 'lù mǎ jiǎo', severity: 'medium', tip: '读 lòu（如读错可写 {{露|漏}}）' },
  { word: '露馅', pinyin: 'lòu xiàn', wrong: 'lù xiàn', severity: 'medium', tip: '读 lòu（如读错可写 {{露馅|漏馅}}）' },
  { word: '曾祖', pinyin: 'zēng zǔ', wrong: 'céng zǔ', severity: 'medium', tip: '确认读 zēng（如读错可写 {{曾祖|增祖}}）' },
  { word: '曾孙', pinyin: 'zēng sūn', wrong: 'céng sūn', severity: 'medium', tip: '确认读 zēng（如读错可写 {{曾孙|增孙}}）' },
  { word: '倔强', pinyin: 'jué jiàng', wrong: 'jué qiáng', severity: 'medium', tip: '确认读 jué jiàng（如读错可写 {{倔强|决匠}}）' },
  { word: '勉强', pinyin: 'miǎn qiǎng', wrong: 'miǎn qiáng', severity: 'medium', tip: '确认读 miǎn qiǎng（如读错可写 {{勉强|免抢}}）' },
  { word: '牵强', pinyin: 'qiān qiǎng', wrong: 'qiān qiáng', severity: 'medium', tip: '确认读 qiān qiǎng（如读错可写 {{牵强|牵抢}}）' },
  { word: '强词夺理', pinyin: 'qiǎng cí', wrong: 'qiáng cí', severity: 'medium', tip: '确认读 qiǎng cí（如读错可写 {{强词|抢词}}）' },
  { word: '参差', pinyin: 'cēn cī', wrong: 'cān chā', severity: 'medium', tip: '确认读 cēn cī' },
  { word: '差强人意', pinyin: 'chā qiáng', wrong: 'chà qiáng', severity: 'medium', tip: '确认读 chā qiáng' },
  { word: '薄荷', pinyin: 'bò he', wrong: 'báo hé', severity: 'medium', tip: '确认读 bò he' },
  { word: '卷宗', pinyin: 'juàn zōng', wrong: 'juǎn zōng', severity: 'medium', tip: '确认读 juàn zōng（如读错可写 {{卷宗|倦宗}}）' },
  { word: '鲜为人知', pinyin: 'xiǎn wéi', wrong: 'xiān wéi', severity: 'medium', tip: '确认读 xiǎn（如读错可写 {{鲜|显}}）' },
  { word: '鲜有', pinyin: 'xiǎn yǒu', wrong: 'xiān yǒu', severity: 'medium', tip: '确认读 xiǎn（如读错可写 {{鲜有|显有}}）' },
  { word: '鲜见', pinyin: 'xiǎn jiàn', wrong: 'xiān jiàn', severity: 'medium', tip: '确认读 xiǎn（如读错可写 {{鲜见|显见}}）' },
  { word: '畜牧', pinyin: 'xù mù', wrong: 'chù mù', severity: 'medium', tip: '确认读 xù mù（如读错可写 {{畜牧|序牧}}）' },
  { word: '劲敌', pinyin: 'jìng dí', wrong: 'jìn dí', severity: 'medium', tip: '确认读 jìng dí（如读错可写 {{劲敌|敬敌}}）' },
  { word: '强劲', pinyin: 'qiáng jìng', wrong: 'qiáng jìn', severity: 'medium', tip: '确认读 qiáng jìng（如读错可写 {{强劲|强敬}}）' },
  { word: '附和', pinyin: 'fù hè', wrong: 'fù hé', severity: 'medium', tip: '确认读 fù hè（如读错可写 {{附和|附贺}}）' },
  { word: '应和', pinyin: 'yìng hè', wrong: 'yìng hé', severity: 'medium', tip: '确认读 yìng hè（如读错可写 {{应和|应贺}}）' },
  { word: '称职', pinyin: 'chèn zhí', wrong: 'chēng zhí', severity: 'medium', tip: '确认读 chèn zhí（如读错可写 {{称职|趁职}}）' },
  { word: '称心', pinyin: 'chèn xīn', wrong: 'chēng xīn', severity: 'medium', tip: '确认读 chèn xīn（如读错可写 {{称心|趁心}}）' },
  { word: '勾当', pinyin: 'gòu dàng', wrong: 'gōu dāng', severity: 'medium', tip: '确认读 gòu dàng（如读错可写 {{勾当|够档}}）' },
  { word: '校对', pinyin: 'jiào duì', wrong: 'xiào duì', severity: 'medium', tip: '确认读 jiào duì（如读错可写 {{校对|叫对}}）' },
  { word: '校正', pinyin: 'jiào zhèng', wrong: 'xiào zhèng', severity: 'medium', tip: '确认读 jiào zhèng（如读错可写 {{校正|叫正}}）' },
  { word: '校勘', pinyin: 'jiào kān', wrong: 'xiào kān', severity: 'medium', tip: '确认读 jiào kān（如读错可写 {{校勘|叫勘}}）' },
  { word: '情不自禁', pinyin: 'jīn', wrong: 'jìn', severity: 'medium', tip: '确认读 jīn（如读错可写 {{禁|今}}）' },
  { word: '忍俊不禁', pinyin: 'jīn', wrong: 'jìn', severity: 'medium', tip: '确认读 jīn（如读错可写 {{禁|今}}）' },
  { word: '禁不住', pinyin: 'jīn bù zhù', wrong: 'jìn bù zhù', severity: 'medium', tip: '确认读 jīn（如读错可写 {{禁不住|今不住}}）' },
  { word: '占星', pinyin: 'zhān xīng', wrong: 'zhàn xīng', severity: 'medium', tip: '确认读 zhān xīng（如读错可写 {{占星|沾星}}）' },
  { word: '投奔', pinyin: 'tóu bèn', wrong: 'tóu bēn', severity: 'medium', tip: '确认读 tóu bèn（如读错可写 {{投奔|投笨}}）' },
  { word: '奔命', pinyin: 'bèn mìng', wrong: 'bēn mìng', severity: 'medium', tip: '确认读 bèn mìng（如读错可写 {{奔命|笨命}}）' },
  { word: '颤栗', pinyin: 'zhàn lì', wrong: 'chàn lì', severity: 'medium', tip: '确认读 zhàn lì（如读错可写 {{颤栗|战栗}}）' },
  { word: '累赘', pinyin: 'léi zhui', wrong: 'lèi zhuì', severity: 'medium', tip: '确认读 léi zhui' },
  { word: '咀嚼', pinyin: 'jǔ jué', wrong: 'jǔ jiáo', severity: 'medium', tip: '确认读 jǔ jué（如读错可写 {{咀嚼|举决}}）' },
  { word: '屏息', pinyin: 'bǐng xī', wrong: 'píng xī', severity: 'medium', tip: '确认读 bǐng xī（如读错可写 {{屏息|饼息}}）' },
  { word: '屏气', pinyin: 'bǐng qì', wrong: 'píng qì', severity: 'medium', tip: '确认读 bǐng qì（如读错可写 {{屏气|饼气}}）' },
  { word: '横财', pinyin: 'hèng cái', wrong: 'héng cái', severity: 'medium', tip: '确认读 hèng cái' },
  { word: '蛮横', pinyin: 'mán hèng', wrong: 'mán héng', severity: 'medium', tip: '确认读 mán hèng' },
  { word: '强横', pinyin: 'qiáng hèng', wrong: 'qiáng héng', severity: 'medium', tip: '确认读 qiáng hèng' },
  { word: '专横', pinyin: 'zhuān hèng', wrong: 'zhuān héng', severity: 'medium', tip: '确认读 zhuān hèng' },
  { word: '史乘', pinyin: 'shǐ shèng', wrong: 'shǐ chéng', severity: 'high', tip: '史书读 shǐ shèng（可用 {{史乘|史胜}}）' },
  { word: '千乘', pinyin: 'qiān shèng', wrong: 'qiān chéng', severity: 'high', tip: '古战车量词读 qiān shèng（可用 {{千乘|千胜}}）' },
  { word: '负荷', pinyin: 'fù hè', wrong: 'fù hé', severity: 'medium', tip: '确认读 fù hè（如读错可写 {{负荷|负贺}}）' },
  { word: '载荷', pinyin: 'zài hè', wrong: 'zài hé', severity: 'medium', tip: '确认读 zài hè（如读错可写 {{载荷|载贺}}）' },
  { word: '翘首', pinyin: 'qiáo shǒu', wrong: 'qiào shǒu', severity: 'medium', tip: '确认读 qiáo shǒu（如读错可写 {{翘首|桥首}}）' },
  { word: '翘楚', pinyin: 'qiáo chǔ', wrong: 'qiào chǔ', severity: 'medium', tip: '确认读 qiáo chǔ（如读错可写 {{翘楚|桥楚}}）' },
  { word: '一打', pinyin: 'yī dá（12个）/ yī dǎ（动词打）', wrong: '量词与动词混读', severity: 'low', exclude: /一打[就起仗开听响完交停发破败倒落下去过来出]/, tip: '量词「一打（12个）」读 yī dá（可用 {{一打|一达}}），动词读 yī dǎ' },
].sort((a, b) => b.word.length - a.word.length);

// 去掉 {{原字|读法}} 中的读法，保留字幕干净原文
export function stripPronunciation(text) {
  return String(text ?? '').replace(INLINE_RE, '$1');
}

export function loadProjectPronunciation(dir = process.cwd()) {
  const file = join(dir, 'pronunciation.json');
  if (!existsSync(file)) return { map: {}, ok: [] };
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return {
    map: raw && typeof raw.map === 'object' && !Array.isArray(raw.map) ? raw.map : {},
    ok: Array.isArray(raw?.ok) ? raw.ok : [],
  };
}

// 合并外部字典（支持直接传 { 原词: 读法 } 或 { map, ok }）
function normalizeConfig(cfg) {
  if (!cfg) return { map: {}, ok: [] };
  if ('map' in cfg || 'ok' in cfg) return { map: cfg.map ?? {}, ok: cfg.ok ?? [] };
  return { map: cfg, ok: [] };
}

// 分析单句台词：同时产出干净字幕、发声文本、显式覆盖、自动纠偏与待人工复核项
export function analyzeText(rawText, { pronunciation = null, autoFix = true } = {}) {
  const raw = String(rawText ?? '');
  const { map, ok } = normalizeConfig(pronunciation);
  const okSet = new Set(ok);
  const displayText = stripPronunciation(raw);

  // 1. 先解析行内 {{原字|读法}}，并用占位符保护已手工覆盖的区间，防止被自动词典二次篡改
  const explicit = [];
  const protectedChunks = [];
  let work = raw.replace(INLINE_RE, (_, orig, speak) => {
    explicit.push({ word: orig, speak });
    const idx = protectedChunks.push(speak) - 1;
    return `\uE000${idx}\uE001`;
  });

  const autoFixed = [];
  const coveredWords = new Set(explicit.map(x => x.word));

  // 2. 应用项目级自定义 map（按词长降序）
  const customEntries = Object.entries(map).sort((a, b) => b[0].length - a[0].length);
  for (const [word, speak] of customEntries) {
    if (!word || !work.includes(word)) continue;
    work = work.replaceAll(word, () => {
      const idx = protectedChunks.push(speak) - 1;
      return `\uE000${idx}\uE001`;
    });
    autoFixed.push({ word, speak, pinyin: '', reason: '项目 pronunciation 覆盖', source: 'project' });
    coveredWords.add(word);
  }

  // 3. 应用内置 AUTO_FIX 自动纠偏（仅替换未被覆盖且未命中 exclude 的词）
  if (autoFix) {
    for (const rule of AUTO_FIX) {
      if (okSet.has(rule.word)) continue;
      if (!work.includes(rule.word)) continue;
      if (rule.exclude && rule.exclude.test(displayText)) continue;
      work = work.replaceAll(rule.word, () => {
        const idx = protectedChunks.push(rule.speak) - 1;
        return `\uE000${idx}\uE001`;
      });
      autoFixed.push({ word: rule.word, speak: rule.speak, pinyin: rule.pinyin, wrong: rule.wrong, reason: rule.reason, source: 'builtin' });
      coveredWords.add(rule.word);
    }
  }

  const speakText = work.replace(/\uE000(\d+)\uE001/g, (_, i) => protectedChunks[+i]);

  // 4. 扫描剩余高危语境歧义词（用 work 扫描可跳过已显式覆盖或已自动修正的词）
  const review = [];
  for (const rule of REVIEW_RULES) {
    if (okSet.has(rule.word) || coveredWords.has(rule.word)) continue;
    if (!work.includes(rule.word)) continue;
    if (rule.exclude && rule.exclude.test(displayText)) continue;
    review.push({
      word: rule.word,
      pinyin: rule.pinyin,
      wrong: rule.wrong,
      severity: rule.severity,
      tip: rule.tip,
    });
  }

  return { raw, displayText, speakText, explicit, autoFixed, review };
}

// 便捷函数：直接把台词转为送入 TTS 的发声文本
export function toSpeakText(rawText, opts = {}) {
  return analyzeText(rawText, opts).speakText;
}
