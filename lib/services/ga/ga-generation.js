import { loadDefaultModel } from '@/lib/services/model-access';
import { TaskStoppedError } from '@/lib/services/task-context';
import logger from '@/lib/util/logger';
import { getGAGenerationPrompt } from '@/lib/llm/prompts/ga-generation';
import { extractJsonFromLLMOutput } from '@/lib/llm/common/util';
import LLMClient from '@/lib/llm/core';

// The start of a text shows its genre and audience, and a whole book is more than a model takes
const MAX_LENGTH = 50000;

/**
 * Generate GA pairs for text content using LLM
 * @param {string} textContent - The text content to analyze
 * @param {string} projectId - The project ID to get the active model for
 * @param {string} userId - The person whose default model is used
 * @param {string} language - Language for generation (default: '中文')
 * @returns {Promise<Array>} - Generated GA pairs
 */
export async function generateGaPairs(textContent, projectId, userId, language = '中文') {
  try {
    logger.info('Starting GA pairs generation');

    // 验证输入参数
    if (!textContent || typeof textContent !== 'string') {
      throw new Error('Invalid text content provided');
    }

    if (!projectId) {
      throw new Error('Project ID is required');
    }

    // Get model configuration
    const model = await loadDefaultModel({ projectId, userId });

    logger.info(`Using model: ${model.modelName} for project ${projectId}`);

    const text = textContent.length > MAX_LENGTH ? `${textContent.slice(0, MAX_LENGTH)}...` : textContent;
    const prompt = await getGAGenerationPrompt(language, { text }, projectId);

    if (!prompt) {
      throw new Error('Failed to generate prompt');
    }

    // Call the LLM API
    const response = await callLLMAPI(model, prompt);

    if (!response) {
      throw new Error('Empty response from LLM');
    }

    // Parse the response
    const gaPairs = parseGaResponse(response);

    logger.info(`Successfully generated ${gaPairs.length} GA pairs`);
    return gaPairs;
  } catch (error) {
    logger.error('Failed to generate GA pairs:', error);
    throw error;
  }
}

/**
 * Call LLM API with the given model and prompt
 * @param {Object} model - Model configuration
 * @param {string} prompt - The prompt to send
 * @returns {Promise<Object|Array>} - Parsed JSON object/array
 */
async function callLLMAPI(model, prompt) {
  try {
    if (!model || !prompt) {
      throw new Error('Model and prompt are required');
    }

    logger.info('Calling LLM API...');

    const llmClient = new LLMClient(model);
    const response = await llmClient.getResponse(prompt); // Changed from llmClient.chat

    if (!response) {
      throw new Error('Invalid response from LLM');
    }

    return response;
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    logger.error('LLM API call failed:', error);
    throw new Error(`LLM API call failed: ${error.message}`);
  }
}

/**
 * Parse GA pairs from LLM response
 * @param {string} response - Raw LLM response
 * @returns {Array} - Parsed GA pairs
 */
function parseGaResponse(response) {
  try {
    // Log the raw response for debugging
    logger.info('Raw LLM response length:', response.length);

    const parsed = extractJsonFromLLMOutput(response);

    if (!parsed) {
      throw new Error('Failed to extract JSON from LLM response');
    }

    // Handle case where response is wrapped in an object
    let gaPairsArray = parsed;
    if (!Array.isArray(parsed)) {
      // Check if it's wrapped in a property
      if (parsed.gaPairs && Array.isArray(parsed.gaPairs)) {
        gaPairsArray = parsed.gaPairs;
      } else if (parsed.pairs && Array.isArray(parsed.pairs)) {
        gaPairsArray = parsed.pairs;
      } else if (parsed.results && Array.isArray(parsed.results)) {
        gaPairsArray = parsed.results;
      } else {
        // Try to convert object format to array format
        const objectKeys = Object.keys(parsed);
        const audienceKeys = objectKeys.filter(key => key.startsWith('audience_'));
        const genreKeys = objectKeys.filter(key => key.startsWith('genre_'));

        if (audienceKeys.length > 0 && genreKeys.length > 0) {
          gaPairsArray = [];
          for (let i = 1; i <= Math.min(audienceKeys.length, genreKeys.length); i++) {
            const audience = parsed[`audience_${i}`];
            const genre = parsed[`genre_${i}`];
            if (audience && genre) {
              gaPairsArray.push({ audience, genre });
            }
          }
        } else {
          throw new Error('Response is not an array and no recognized array property found');
        }
      }
    }

    // Validate the structure
    const validatedPairs = gaPairsArray.map((pair, index) => {
      if (!pair.genre || !pair.audience) {
        throw new Error(`GA pair ${index + 1} missing genre or audience`);
      }

      if (!pair.genre.title || !pair.genre.description || !pair.audience.title || !pair.audience.description) {
        throw new Error(`GA pair ${index + 1} missing required fields`);
      }

      return {
        genre: {
          title: String(pair.genre.title).trim(),
          description: String(pair.genre.description).trim()
        },
        audience: {
          title: String(pair.audience.title).trim(),
          description: String(pair.audience.description).trim()
        }
      };
    });

    if (validatedPairs.length === 0) {
      throw new Error('No GA pairs in LLM response');
    }

    logger.info(`Successfully parsed ${validatedPairs.length} GA pairs`);
    return validatedPairs.slice(0, 5);
  } catch (error) {
    logger.error('Failed to parse GA response:', error);
    throw error;
  }
}
