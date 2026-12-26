import { promptLanguage } from '@/lib/llm/common/prompt-language';

export function getQuestionTemplate(questionTemplate, language) {
  const code = promptLanguage(language);
  let templatePrompt = '';
  let outputFormatPrompt = '';
  if (questionTemplate) {
    const { customFormat, description, labels, answerType } = questionTemplate;
    if (description) {
      templatePrompt = `\n\n${description}`;
    }
    if (answerType === 'label') {
      outputFormatPrompt =
        code === 'zh'
          ? `\n\n ## 输出格式 \n\n 最终输出必须是一个字符串数组，而且必须在以下数组中选择，如果答案不在目标数组中，返回：["其他"] 不得额外添加任何其他信息：\n\n${labels}`
          : code === 'th'
            ? `\n\n ## รูปแบบผลลัพธ์ \n\n ผลลัพธ์สุดท้ายต้องเป็นอาร์เรย์ของสตริง และต้องเลือกจากอาร์เรย์ต่อไปนี้เท่านั้น หากคำตอบไม่อยู่ในอาร์เรย์ ให้ส่งคืน: ["อื่นๆ"] ห้ามเพิ่มข้อมูลอื่นใด: \n\n${labels}`
            : ` \n\n ## Output Format \n\n Final output must be a string array, and must be selected from the following array, if the answer is not in the target array, return: ["other"] No additional information can be added: \n\n${labels}`;
    } else if (answerType === 'custom_format') {
      outputFormatPrompt =
        code === 'zh'
          ? `\n\n ## 输出格式 \n\n 最终输出必须严格遵循以下结构，不得额外添加任何其他信息：\n\n${customFormat}`
          : code === 'th'
            ? `\n\n ## รูปแบบผลลัพธ์ \n\n ผลลัพธ์สุดท้ายต้องเป็นไปตามโครงสร้างต่อไปนี้อย่างเคร่งครัด ห้ามเพิ่มข้อมูลอื่นใด: \n\n${customFormat}`
            : ` \n\n ## Output Format \n\n Final output must strictly follow the following structure, no additional information can be added: \n\n${customFormat}`;
    }
  }
  return {
    templatePrompt,
    outputFormatPrompt
  };
}
