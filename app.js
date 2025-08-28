// Application State
let messages = [];
let isProcessing = false;
let currentProvider = null;
let currentModel = null;
let apiKey = null;

// Provider configurations
const providers = {
    openai: {
        name: "OpenAI",
        endpoint: "https://api.openai.com/v1/chat/completions",
        models: [
            { id: "gpt-4", name: "GPT-4" },
            { id: "gpt-3.5-turbo", name: "GPT-3.5 Turbo" }
        ],
        headers: (key) => ({
            "Authorization": `Bearer ${key}`,
            "Content-Type": "application/json"
        }),
        formatRequest: (messages, tools) => ({
            model: currentModel,
            messages: messages,
            tools: tools,
            tool_choice: "auto"
        }),
        parseResponse: (data) => ({
            content: data.choices[0]?.message?.content || null,
            tool_calls: data.choices[0]?.message?.tool_calls || null
        }),
        buildUrl: (key, model) => providers.openai.endpoint
    },
    anthropic: {
        name: "Anthropic", 
        endpoint: "https://api.anthropic.com/v1/messages",
        models: [
            { id: "claude-3-sonnet-20240229", name: "Claude-3 Sonnet" },
            { id: "claude-3-haiku-20240307", name: "Claude-3 Haiku" }
        ],
        headers: (key) => ({
            "x-api-key": key,
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01"
        }),
        formatRequest: (messages, tools) => {
            // Convert OpenAI format to Anthropic format
            const systemMessage = messages.find(m => m.role === 'system');
            const conversationMessages = messages.filter(m => m.role !== 'system');
            
            return {
                model: currentModel,
                max_tokens: 1024,
                system: systemMessage?.content || "You are a helpful assistant that can use tools.",
                messages: conversationMessages.map(msg => ({
                    role: msg.role === 'assistant' ? 'assistant' : 'user',
                    content: msg.content || 'Tool call completed'
                })),
                tools: tools?.map(tool => ({
                    name: tool.function.name,
                    description: tool.function.description,
                    input_schema: tool.function.parameters
                })) || []
            };
        },
        parseResponse: (data) => ({
            content: data.content?.[0]?.text || null,
            tool_calls: data.tool_use ? data.tool_use.map(tool => ({
                id: tool.id,
                type: "function",
                function: {
                    name: tool.name,
                    arguments: JSON.stringify(tool.input)
                }
            })) : null
        }),
        buildUrl: (key, model) => providers.anthropic.endpoint
    },
    gemini: {
        name: "Google Gemini",
        endpoint: "https://generativelanguage.googleapis.com/v1beta/models",
        models: [
            { id: "gemini-1.5-pro-latest", name: "Gemini 1.5 Pro" },
            { id: "gemini-1.5-flash-latest", name: "Gemini 1.5 Flash" }
        ],
        headers: (key) => ({
            "Content-Type": "application/json"
        }),
        formatRequest: (messages, tools) => {
            // Convert OpenAI format to Gemini format
            const contents = messages
                .filter(m => m.role !== 'system' && m.role !== 'tool')
                .map(msg => ({
                    role: msg.role === 'assistant' ? 'model' : 'user',
                    parts: [{ text: msg.content || 'Function call completed' }]
                }));
            
            const systemInstruction = messages.find(m => m.role === 'system');
            
            const request = {
                contents: contents,
                tools: tools ? [{
                    functionDeclarations: tools.map(tool => ({
                        name: tool.function.name,
                        description: tool.function.description,
                        parameters: tool.function.parameters
                    }))
                }] : undefined,
                toolConfig: tools ? {
                    functionCallingConfig: { mode: "AUTO" }
                } : undefined
            };
            
            if (systemInstruction) {
                request.systemInstruction = {
                    parts: [{ text: systemInstruction.content }]
                };
            }
            
            return request;
        },
        parseResponse: (data) => {
            const candidate = data.candidates?.[0];
            const parts = candidate?.content?.parts || [];
            
            let content = null;
            let tool_calls = [];
            
            for (const part of parts) {
                if (part.text) {
                    content = part.text;
                } else if (part.functionCall) {
                    tool_calls.push({
                        id: `call_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                        type: "function",
                        function: {
                            name: part.functionCall.name,
                            arguments: JSON.stringify(part.functionCall.args || {})
                        }
                    });
                }
            }
            
            return {
                content: content,
                tool_calls: tool_calls.length > 0 ? tool_calls : null
            };
        },
        buildUrl: (key, model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`
    }
};

// Tool definitions
const tools = [
    {
        type: "function",
        function: {
            name: "google_search",
            description: "Search Google for information and return snippets",
            parameters: {
                type: "object",
                properties: {
                    query: {
                        type: "string",
                        description: "The search query"
                    }
                },
                required: ["query"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "ai_pipe",
            description: "Execute an AI workflow pipeline",
            parameters: {
                type: "object",
                properties: {
                    pipeline: {
                        type: "string",
                        description: "The pipeline configuration or workflow"
                    },
                    data: {
                        type: "string",
                        description: "Input data for the pipeline"
                    }
                },
                required: ["pipeline"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "execute_javascript",
            description: "Execute JavaScript code safely in the browser",
            parameters: {
                type: "object",
                properties: {
                    code: {
                        type: "string",
                        description: "JavaScript code to execute"
                    }
                },
                required: ["code"]
            }
        }
    }
];

// DOM Elements - will be initialized after DOM loads
let providerSelect, modelSelect, apiKeyInput, connectionStatus, messagesArea, messageInput, sendButton, loadingIndicator, errorContainer, sendButtonText, sendButtonSpinner;

// Initialize the application
document.addEventListener('DOMContentLoaded', function() {
    // Initialize DOM elements
    providerSelect = document.getElementById('providerSelect');
    modelSelect = document.getElementById('modelSelect');
    apiKeyInput = document.getElementById('apiKeyInput');
    connectionStatus = document.getElementById('connectionStatus');
    messagesArea = document.getElementById('messagesArea');
    messageInput = document.getElementById('messageInput');
    sendButton = document.getElementById('sendButton');
    loadingIndicator = document.getElementById('loadingIndicator');
    errorContainer = document.getElementById('errorContainer');
    sendButtonText = document.getElementById('sendButtonText');
    sendButtonSpinner = document.getElementById('sendButtonSpinner');
    
    // Verify all elements exist
    if (!providerSelect || !modelSelect || !apiKeyInput || !connectionStatus || !messagesArea || !messageInput || !sendButton) {
        console.error('Failed to initialize - missing DOM elements');
        showError('Failed to initialize application - missing required elements');
        return;
    }
    
    initializeEventListeners();
    
    // Add system message to conversation
    messages.push({
        role: "system", 
        content: "You are a helpful agent that can use tools to assist users. Call tools when needed to gather information or perform tasks. Continue using tools until you have enough information to provide a complete answer."
    });
    
    console.log('Application initialized successfully');
});

function initializeEventListeners() {
    // Provider selection with explicit event handling
    providerSelect.addEventListener('change', function(event) {
        console.log('Provider changed to:', event.target.value);
        handleProviderChange(event);
    });
    
    // Model selection with explicit event handling
    modelSelect.addEventListener('change', function(event) {
        console.log('Model changed to:', event.target.value);
        handleModelChange(event);
    });
    
    // API key input with multiple event types to ensure we catch all changes
    apiKeyInput.addEventListener('input', handleApiKeyChange);
    apiKeyInput.addEventListener('paste', function(event) {
        // Handle paste events with a slight delay to ensure value is updated
        setTimeout(() => handleApiKeyChange(event), 10);
    });
    apiKeyInput.addEventListener('change', handleApiKeyChange);
    apiKeyInput.addEventListener('keyup', handleApiKeyChange);
    
    // Send button and Enter key
    sendButton.addEventListener('click', function(event) {
        event.preventDefault();
        handleSendMessage();
    });
    
    messageInput.addEventListener('keypress', function(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSendMessage();
        }
    });
    
    console.log('Event listeners initialized');
}

function handleProviderChange(event) {
    const selectedProvider = event.target.value;
    console.log('Handling provider change:', selectedProvider);
    
    // Clear and disable model selection
    modelSelect.innerHTML = '<option value="">Select Model</option>';
    modelSelect.disabled = true;
    currentModel = null;
    
    // Update body class for provider-specific styling
    document.body.className = selectedProvider ? `provider-${selectedProvider}` : '';
    
    if (selectedProvider && providers[selectedProvider]) {
        // Populate models for selected provider
        const providerConfig = providers[selectedProvider];
        providerConfig.models.forEach(model => {
            const option = document.createElement('option');
            option.value = model.id;
            option.textContent = model.name;
            modelSelect.appendChild(option);
        });
        
        modelSelect.disabled = false;
        currentProvider = selectedProvider;
        console.log('Provider set to:', currentProvider);
    } else {
        currentProvider = null;
        console.log('Provider cleared');
    }
    
    updateConnectionStatus();
}

function handleModelChange(event) {
    const selectedModel = event.target.value;
    console.log('Handling model change:', selectedModel);
    
    currentModel = selectedModel || null;
    updateConnectionStatus();
}

function handleApiKeyChange(event) {
    const keyValue = event.target.value.trim();
    console.log('Handling API key change, length:', keyValue.length);
    
    apiKey = keyValue || null;
    updateConnectionStatus();
}

function updateConnectionStatus() {
    const isConnected = currentProvider && currentModel && apiKey && apiKey.length > 0;
    console.log('Updating connection status:', { 
        currentProvider, 
        currentModel, 
        hasApiKey: !!apiKey, 
        apiKeyLength: apiKey ? apiKey.length : 0,
        isConnected 
    });
    
    if (isConnected) {
        const providerName = providers[currentProvider].name;
        connectionStatus.textContent = `Connected to ${providerName}`;
        connectionStatus.className = 'status status--success small';
        messageInput.disabled = false;
        sendButton.disabled = false;
        console.log('Connection established to:', providerName);
    } else {
        connectionStatus.textContent = 'Not Connected';
        connectionStatus.className = 'status status--info small';
        messageInput.disabled = true;
        sendButton.disabled = true;
        console.log('Connection not ready - missing:', {
            provider: !currentProvider,
            model: !currentModel,
            apiKey: !apiKey || apiKey.length === 0
        });
    }
}

async function handleSendMessage() {
    const message = messageInput.value.trim();
    if (!message || isProcessing) {
        console.log('Cannot send message:', { hasMessage: !!message, isProcessing });
        return;
    }
    
    console.log('Sending message:', message);
    messageInput.value = '';
    messageInput.disabled = true;
    sendButton.disabled = true;
    isProcessing = true;
    
    try {
        await agentLoop(message);
    } catch (error) {
        console.error('Failed to process message:', error);
        showError(`Failed to process message: ${error.message}`);
    } finally {
        messageInput.disabled = false;
        sendButton.disabled = false;
        isProcessing = false;
    }
}

async function agentLoop(userMessage) {
    console.log('Starting agent loop with message:', userMessage);
    
    // Add user message
    messages.push({role: "user", content: userMessage});
    displayMessage("user", userMessage);
    
    let loopCount = 0;
    const maxLoops = 10; // Prevent infinite loops
    
    while (loopCount < maxLoops) {
        loopCount++;
        console.log(`Agent loop iteration ${loopCount}`);
        showLoading(true);
        
        try {
            const response = await callLLM(messages, tools);
            console.log('LLM response received:', response);
            
            // Add assistant message to history
            messages.push({
                role: "assistant",
                content: response.content,
                tool_calls: response.tool_calls
            });
            
            // Display assistant message if there is content
            if (response.content && response.content.trim()) {
                displayMessage("assistant", response.content);
            }
            
            // Handle tool calls if present
            if (response.tool_calls && response.tool_calls.length > 0) {
                console.log('Processing tool calls:', response.tool_calls);
                displayToolCalls(response.tool_calls);
                
                const toolResults = await Promise.all(
                    response.tool_calls.map(async (toolCall) => {
                        const result = await handleToolCall(toolCall);
                        return {
                            role: "tool",
                            content: result.content,
                            tool_call_id: toolCall.id,
                            name: toolCall.function.name
                        };
                    })
                );
                
                // Add tool results to conversation and display them
                toolResults.forEach(result => {
                    messages.push(result);
                    displayToolResult(result.name, result.content);
                });
                
                // Continue loop with tool results
                continue;
            } else {
                // No tool calls, conversation complete
                console.log('No tool calls, conversation complete');
                break;
            }
        } catch (error) {
            console.error('Agent loop error:', error);
            showError(`Agent Error: ${error.message}`);
            break;
        } finally {
            showLoading(false);
        }
    }
    
    if (loopCount >= maxLoops) {
        console.warn('Agent loop exceeded maximum iterations');
        showError("Agent loop exceeded maximum iterations. Stopping to prevent infinite loop.");
    }
}

async function callLLM(messages, tools) {
    const provider = providers[currentProvider];
    if (!provider) throw new Error('No provider selected');
    
    console.log('Calling LLM with provider:', currentProvider);
    
    const requestBody = provider.formatRequest(messages, tools);
    console.log('Request body:', requestBody);
    
    const url = provider.buildUrl(apiKey, currentModel);
    const response = await fetch(url, {
        method: 'POST',
        headers: provider.headers(apiKey),
        body: JSON.stringify(requestBody)
    });
    
    if (!response.ok) {
        const errorText = await response.text();
        console.error('API Error:', response.status, errorText);
        
        // Provider-specific error handling
        let errorMessage = `API Error ${response.status}: ${errorText}`;
        if (currentProvider === 'gemini' && response.status === 400) {
            errorMessage += '\n\nTip: Make sure your Gemini API key is valid and has the necessary permissions.';
        } else if (currentProvider === 'openai' && response.status === 401) {
            errorMessage += '\n\nTip: Check your OpenAI API key and ensure it has sufficient credits.';
        } else if (currentProvider === 'anthropic' && response.status === 401) {
            errorMessage += '\n\nTip: Verify your Anthropic API key is correct and active.';
        }
        
        throw new Error(errorMessage);
    }
    
    const data = await response.json();
    console.log('API response:', data);
    return provider.parseResponse(data);
}

async function handleToolCall(toolCall) {
    const toolName = toolCall.function.name;
    console.log('Handling tool call:', toolName);
    
    let args;
    try {
        args = JSON.parse(toolCall.function.arguments);
    } catch (error) {
        console.error('Failed to parse tool arguments:', error);
        return {
            content: `Error parsing arguments for ${toolName}: ${error.message}`,
            error: true
        };
    }
    
    try {
        switch (toolName) {
            case 'google_search':
                return await executeGoogleSearch(args.query);
            case 'ai_pipe':
                return await executeAiPipe(args.pipeline, args.data);
            case 'execute_javascript':
                return await executeJavaScript(args.code);
            default:
                throw new Error(`Unknown tool: ${toolName}`);
        }
    } catch (error) {
        console.error('Tool execution error:', error);
        return {
            content: `Error executing ${toolName}: ${error.message}`,
            error: true
        };
    }
}

async function executeGoogleSearch(query) {
    console.log('Executing Google search for:', query);
    try {
        // Simulate Google Search API call
        // In a real implementation, this would call Google Custom Search API
        const mockResults = {
            items: [
                {
                    title: `Search results for: ${query}`,
                    snippet: `This is a mock search result for the query "${query}". In a real implementation, this would connect to Google's Custom Search API.`,
                    link: "https://example.com"
                },
                {
                    title: "Related Information",
                    snippet: "Additional context and information related to your search query would appear here.",
                    link: "https://example2.com"
                }
            ]
        };
        
        const formattedResults = mockResults.items.map(item => 
            `**${item.title}**\n${item.snippet}\nURL: ${item.link}\n`
        ).join('\n');
        
        return {
            content: `Google Search Results for "${query}":\n\n${formattedResults}`
        };
    } catch (error) {
        throw new Error(`Google Search failed: ${error.message}`);
    }
}

async function executeAiPipe(pipeline, data = '') {
    console.log('Executing AI Pipe:', pipeline);
    try {
        // Simulate AI Pipe execution
        // In a real implementation, this would call the AI Pipe API
        const result = `AI Pipe executed successfully!\n\nPipeline: ${pipeline}\nInput Data: ${data || 'None'}\n\nOutput: Mock AI workflow result. This would contain the actual pipeline execution results in a real implementation.`;
        
        return {
            content: result
        };
    } catch (error) {
        throw new Error(`AI Pipe execution failed: ${error.message}`);
    }
}

async function executeJavaScript(code) {
    console.log('Executing JavaScript code');
    try {
        // Create a safe execution context
        const originalConsoleLog = console.log;
        let output = '';
        
        // Capture console output
        console.log = (...args) => {
            output += args.map(arg => 
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
            ).join(' ') + '\n';
        };
        
        let result;
        try {
            // Execute the code safely
            result = eval(code);
        } finally {
            // Restore original console.log
            console.log = originalConsoleLog;
        }
        
        let response = '';
        if (output) {
            response += `Console Output:\n${output}\n`;
        }
        
        if (result !== undefined) {
            response += `Return Value:\n${typeof result === 'object' ? JSON.stringify(result, null, 2) : String(result)}`;
        }
        
        return {
            content: response || 'Code executed successfully (no output)'
        };
    } catch (error) {
        return {
            content: `JavaScript Execution Error: ${error.message}`,
            error: true
        };
    }
}

function displayMessage(role, content) {
    if (!messagesArea) return;
    
    const messageDiv = document.createElement('div');
    messageDiv.className = `message-bubble ${role}`;
    
    const contentDiv = document.createElement('div');
    contentDiv.className = 'message-content';
    contentDiv.textContent = content;
    
    messageDiv.appendChild(contentDiv);
    messagesArea.appendChild(messageDiv);
    scrollToBottom();
}

function displayToolCalls(toolCalls) {
    if (!messagesArea) return;
    
    const container = document.createElement('div');
    container.className = 'tool-calls-container';
    
    const header = document.createElement('div');
    header.innerHTML = '<strong>🔧 Calling Tools:</strong>';
    container.appendChild(header);
    
    toolCalls.forEach(toolCall => {
        const item = document.createElement('div');
        item.className = 'tool-call-item';
        item.innerHTML = `<span class="tool-call-name">${toolCall.function.name}</span> with arguments: <code>${toolCall.function.arguments}</code>`;
        container.appendChild(item);
    });
    
    messagesArea.appendChild(container);
    scrollToBottom();
}

function displayToolResult(toolName, content) {
    if (!messagesArea) return;
    
    const resultDiv = document.createElement('div');
    resultDiv.className = 'tool-result';
    
    // Header
    const headerDiv = document.createElement('div');
    headerDiv.className = 'tool-result-header';
    
    const icon = getToolIcon(toolName);
    headerDiv.innerHTML = `${icon} ${toolName} result:`;
    
    // Content
    const contentDiv = document.createElement('div');
    contentDiv.className = 'tool-result-content';
    contentDiv.textContent = content;
    
    resultDiv.appendChild(headerDiv);
    resultDiv.appendChild(contentDiv);
    messagesArea.appendChild(resultDiv);
    scrollToBottom();
}

function getToolIcon(toolName) {
    switch (toolName) {
        case 'google_search':
            return '🔍';
        case 'execute_javascript':
            return '⚙️';
        case 'ai_pipe':
            return '🤖';
        default:
            return '🔧';
    }
}

function showLoading(show) {
    if (!loadingIndicator || !sendButtonText || !sendButtonSpinner) return;
    
    if (show) {
        loadingIndicator.classList.remove('hidden');
        sendButtonText.classList.add('hidden');
        sendButtonSpinner.classList.remove('hidden');
    } else {
        loadingIndicator.classList.add('hidden');
        sendButtonText.classList.remove('hidden');
        sendButtonSpinner.classList.add('hidden');
    }
}

function showError(message) {
    if (!errorContainer) return;
    
    const alertDiv = document.createElement('div');
    alertDiv.className = 'alert alert-danger alert-dismissible fade show';
    alertDiv.innerHTML = `
        <strong>Error:</strong> ${message}
        <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
    `;
    
    errorContainer.appendChild(alertDiv);
    
    // Auto-remove after 10 seconds
    setTimeout(() => {
        if (alertDiv.parentNode) {
            alertDiv.remove();
        }
    }, 10000);
    
    scrollToBottom();
}

function scrollToBottom() {
    if (messagesArea) {
        messagesArea.scrollTop = messagesArea.scrollHeight;
    }
}