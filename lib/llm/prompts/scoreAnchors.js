import { promptLanguage } from '@/lib/llm/common/prompt-language';

/**
 * 默认评分规则。浏览器端也会导入本文件，因此这里不能 import 任何服务端模块。
 */

// ============ 默认评分规则常量 ============

// 简答题默认评分规则（中文）
export const DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_ZH = [
  { range: '1.0', description: '完全等价正确（数值/范围/实体/要点都对）；无冲突或编造。' },
  { range: '0.8-0.9', description: '基本正确；仅有轻微不严谨或漏次要点；无关键错误。' },
  { range: '0.6-0.7', description: '部分正确但存在明显遗漏；核心方向仍对；无重大错误。' },
  { range: '0.3-0.5', description: '仅命中少量信息；或存在多处不准确；难以认为回答到位。' },
  { range: '0.0-0.2', description: '答非所问/关键事实错误/大量编造/空答。' }
];

// 简答题默认评分规则（英文）
export const DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_EN = [
  { range: '1.0', description: 'Fully equivalent correct; no contradictions or fabrication.' },
  { range: '0.8-0.9', description: 'Mostly correct; only minor omissions/imprecision; no key errors.' },
  { range: '0.6-0.7', description: 'Partly correct with clear omissions; core direction correct; no major errors.' },
  { range: '0.3-0.5', description: 'Only small parts correct and/or multiple inaccuracies; inadequate.' },
  { range: '0.0-0.2', description: 'Off-topic / key factual wrong / heavy fabrication / empty.' }
];

// 开放题默认评分规则（中文）
export const DEFAULT_OPEN_ENDED_SCORE_ANCHORS_ZH = [
  { range: '1.0', description: '关键点充分且正确；论证扎实；无明显错误；细节具体。' },
  { range: '0.8-0.9', description: '整体很强；仅有轻微遗漏/措辞不严谨；无关键错误。' },
  { range: '0.6-0.7', description: '能回答问题但不够完整或偏泛；论证一般；可能有小错误。' },
  { range: '0.3-0.5', description: '明显不完整、偏题或泛泛而谈；或包含多处不准确。' },
  { range: '0.0-0.2', description: '答非所问/大量编造/严重错误/空答。' }
];

// 开放题默认评分规则（英文）
export const DEFAULT_OPEN_ENDED_SCORE_ANCHORS_EN = [
  { range: '1.0', description: 'Correct, thorough, well-justified, concrete; no notable errors.' },
  { range: '0.8-0.9', description: 'Strong overall; only minor omissions/wording; no key errors.' },
  { range: '0.6-0.7', description: 'Adequate but incomplete or generic; average reasoning; maybe minor errors.' },
  { range: '0.3-0.5', description: 'Incomplete, off-topic, or overly generic; and/or multiple inaccuracies.' },
  { range: '0.0-0.2', description: 'Irrelevant, largely fabricated, severely wrong, or empty.' }
];

// Kısa cevap varsayılan puanlama kuralları (Türkçe)
export const DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_TR = [
  { range: '1.0', description: 'Tamamen eşdeğer doğru; çelişki veya uydurma yok.' },
  { range: '0.8-0.9', description: 'Çoğunlukla doğru; yalnızca küçük eksiklikler/belirsizlikler; kritik hata yok.' },
  { range: '0.6-0.7', description: 'Kısmen doğru, açık eksiklikler var; temel yön doğru; büyük hata yok.' },
  { range: '0.3-0.5', description: 'Yalnızca küçük kısımlar doğru ve/veya birden fazla yanlışlık; yetersiz.' },
  { range: '0.0-0.2', description: 'Konu dışı / temel olgusal hata / ağır uydurma / boş.' }
];

// Açık uçlu varsayılan puanlama kuralları (Türkçe)
export const DEFAULT_OPEN_ENDED_SCORE_ANCHORS_TR = [
  { range: '1.0', description: 'Doğru, kapsamlı, iyi gerekçelendirilmiş, somut; önemli hata yok.' },
  { range: '0.8-0.9', description: 'Genel olarak güçlü; yalnızca küçük eksiklikler/ifade sorunları; kritik hata yok.' },
  { range: '0.6-0.7', description: 'Yeterli ama eksik veya genel; ortalama muhakeme; küçük hatalar olabilir.' },
  { range: '0.3-0.5', description: 'Eksik, konu dışı veya aşırı genel; ve/veya birden fazla yanlışlık.' },
  { range: '0.0-0.2', description: 'İlgisiz, büyük ölçüde uydurma, ciddi şekilde yanlış veya boş.' }
];

// คำถามตอบสั้น: เกณฑ์คะแนนเริ่มต้น (ไทย)
export const DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_TH = [
  { range: '1.0', description: 'ถูกต้องเทียบเท่าคำตอบอ้างอิงทั้งหมด ไม่ขัดแย้งหรือแต่งข้อมูล' },
  { range: '0.8-0.9', description: 'ถูกต้องเป็นส่วนใหญ่ ขาดหรือคลาดเคลื่อนเพียงเล็กน้อย ไม่มีข้อผิดพลาดสำคัญ' },
  { range: '0.6-0.7', description: 'ถูกต้องบางส่วนแต่ขาดหายชัดเจน ทิศทางหลักยังถูก ไม่มีข้อผิดพลาดร้ายแรง' },
  { range: '0.3-0.5', description: 'ถูกต้องเพียงส่วนน้อย หรือคลาดเคลื่อนหลายจุด ยังตอบได้ไม่เพียงพอ' },
  { range: '0.0-0.2', description: 'ตอบไม่ตรงคำถาม / ข้อเท็จจริงสำคัญผิด / แต่งข้อมูลจำนวนมาก / ไม่ได้ตอบ' }
];

// คำถามปลายเปิด: เกณฑ์คะแนนเริ่มต้น (ไทย)
export const DEFAULT_OPEN_ENDED_SCORE_ANCHORS_TH = [
  { range: '1.0', description: 'ถูกต้อง ครบถ้วน มีเหตุผลรองรับหนักแน่น รายละเอียดเป็นรูปธรรม ไม่มีข้อผิดพลาดที่เห็นได้ชัด' },
  { range: '0.8-0.9', description: 'โดยรวมดีมาก ขาดหรือใช้ถ้อยคำไม่รัดกุมเพียงเล็กน้อย ไม่มีข้อผิดพลาดสำคัญ' },
  { range: '0.6-0.7', description: 'ตอบคำถามได้แต่ไม่ครบหรือกว้างเกินไป การให้เหตุผลปานกลาง อาจมีข้อผิดพลาดเล็กน้อย' },
  { range: '0.3-0.5', description: 'ไม่ครบถ้วนชัดเจน ออกนอกประเด็น หรือกว้างเกินไป หรือคลาดเคลื่อนหลายจุด' },
  { range: '0.0-0.2', description: 'ไม่เกี่ยวข้อง แต่งข้อมูลเป็นส่วนใหญ่ ผิดร้ายแรง หรือไม่ได้ตอบ' }
];

/**
 * 获取默认评分规则
 * @param {string} questionType - 题目类型：'short_answer' 或 'open_ended'
 * @param {string} language - 语言：'zh-CN' 或 'en'
 * @returns {Array} 评分规则数组
 */
export function getDefaultScoreAnchors(questionType, language = 'zh-CN') {
  const anchors =
    questionType === 'open_ended'
      ? {
          zh: DEFAULT_OPEN_ENDED_SCORE_ANCHORS_ZH,
          en: DEFAULT_OPEN_ENDED_SCORE_ANCHORS_EN,
          tr: DEFAULT_OPEN_ENDED_SCORE_ANCHORS_TR,
          th: DEFAULT_OPEN_ENDED_SCORE_ANCHORS_TH
        }
      : {
          zh: DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_ZH,
          en: DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_EN,
          tr: DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_TR,
          th: DEFAULT_SHORT_ANSWER_SCORE_ANCHORS_TH
        };
  return anchors[promptLanguage(language)];
}

/**
 * 将评分规则数组格式化为提示词文本
 * @param {Array} scoreAnchors - 评分规则数组
 * @returns {string} 格式化后的文本
 */
export function formatScoreAnchors(scoreAnchors) {
  if (!scoreAnchors || scoreAnchors.length === 0) {
    return '';
  }
  return scoreAnchors.map(anchor => `- ${anchor.range}：${anchor.description}`).join('\n');
}
