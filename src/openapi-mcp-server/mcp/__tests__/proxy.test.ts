import { OpenAPIV3 } from 'openapi-types'
import { HttpClient } from '../../client/http-client'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'

// Mock the dependencies
vi.mock('../../client/http-client')
vi.mock('@modelcontextprotocol/sdk/server/index.js')

// Use vi.hoisted to ensure mock functions are available during module loading
const {
  mockLoadWorkspaceConfig,
  mockGetWorkspace,
  mockGetWorkspaceHeaders,
  mockIsMultiWorkspaceMode,
  mockGetAvailableWorkspaces,
  mockDescribeWorkspaceConfig,
  mockLoadToolsetConfig,
  mockIsApiOperationEnabled,
  mockIsCustomToolEnabled,
  mockDescribeConfig,
} = vi.hoisted(() => ({
  mockLoadWorkspaceConfig: vi.fn(),
  mockGetWorkspace: vi.fn(),
  mockGetWorkspaceHeaders: vi.fn(),
  mockIsMultiWorkspaceMode: vi.fn(),
  mockGetAvailableWorkspaces: vi.fn(),
  mockDescribeWorkspaceConfig: vi.fn(),
  mockLoadToolsetConfig: vi.fn(),
  mockIsApiOperationEnabled: vi.fn(),
  mockIsCustomToolEnabled: vi.fn(),
  mockDescribeConfig: vi.fn(),
}))

// Mock paths resolved relative to this test file
// From __tests__/proxy.test.ts -> ../../ goes to openapi-mcp-server, then ../../../ goes to src
vi.mock('../../../workspace-config', () => ({
  loadWorkspaceConfig: mockLoadWorkspaceConfig,
  getWorkspace: mockGetWorkspace,
  getWorkspaceHeaders: mockGetWorkspaceHeaders,
  isMultiWorkspaceMode: mockIsMultiWorkspaceMode,
  getAvailableWorkspaces: mockGetAvailableWorkspaces,
  describeWorkspaceConfig: mockDescribeWorkspaceConfig,
}))

vi.mock('../../../toolset-config', () => ({
  loadToolsetConfig: mockLoadToolsetConfig,
  isApiOperationEnabled: mockIsApiOperationEnabled,
  isCustomToolEnabled: mockIsCustomToolEnabled,
  describeConfig: mockDescribeConfig,
}))

import { MCPProxy } from '../proxy'

describe('MCPProxy', () => {
  let proxy: MCPProxy
  let mockOpenApiSpec: OpenAPIV3.Document
  const originalEnv = process.env

  beforeEach(() => {
    // Reset all mocks
    vi.clearAllMocks()

    // Set up default mock implementations - empty workspace (no tokens)
    mockLoadWorkspaceConfig.mockReturnValue({
      workspaces: new Map(),
      defaultWorkspace: null,
    })
    mockGetWorkspace.mockReturnValue(null)
    mockGetWorkspaceHeaders.mockReturnValue({})
    mockIsMultiWorkspaceMode.mockReturnValue(false)
    mockGetAvailableWorkspaces.mockReturnValue([])
    mockDescribeWorkspaceConfig.mockReturnValue('Workspace config: none')

    mockLoadToolsetConfig.mockReturnValue({
      enabled: true,
      mode: 'standard',
      apiOperations: { enabled: true, allowlist: [], blocklist: [] },
      customTools: { enabled: true, allowlist: [], blocklist: [] },
    })
    mockIsApiOperationEnabled.mockReturnValue(true)
    mockIsCustomToolEnabled.mockReturnValue(true)
    mockDescribeConfig.mockReturnValue('Toolset config: all enabled')

    // Reset env - create clean env without any Notion-related vars
    const cleanEnv: Record<string, string | undefined> = {}
    for (const [key, value] of Object.entries(originalEnv)) {
      if (!key.startsWith('NOTION_') && !key.startsWith('OPENAPI_MCP')) {
        cleanEnv[key] = value
      }
    }
    process.env = cleanEnv

    // Setup minimal OpenAPI spec for testing
    mockOpenApiSpec = {
      openapi: '3.0.0',
      servers: [{ url: 'http://localhost:3000' }],
      info: {
        title: 'Test API',
        version: '1.0.0',
      },
      paths: {
        '/test': {
          get: {
            operationId: 'getTest',
            responses: {
              '200': {
                description: 'Success',
              },
            },
          },
        },
      },
    }
  })

  afterEach(() => {
    process.env = originalEnv
  })

  describe('constructor', () => {
    it('should create proxy without throwing when no tokens configured', () => {
      expect(() => new MCPProxy('test-proxy', mockOpenApiSpec)).not.toThrow()
    })

    it('should throw when no base URL in OpenAPI spec', () => {
      const noServerSpec = { ...mockOpenApiSpec, servers: undefined }
      expect(() => new MCPProxy('test-proxy', noServerSpec)).toThrow('No base URL found in OpenAPI spec')
    })
  })

  describe('listTools handler', () => {
    it('should return converted tools from OpenAPI spec', async () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      const server = (proxy as any).server
      const listToolsHandler = server.setRequestHandler.mock.calls[0].filter((x: unknown) => typeof x === 'function')[0]
      const result = await listToolsHandler()

      expect(result).toHaveProperty('tools')
      expect(Array.isArray(result.tools)).toBe(true)
    })

    it('should truncate tool names exceeding 64 characters', async () => {
      mockOpenApiSpec.paths = {
        '/test': {
          get: {
            operationId: 'a'.repeat(65),
            responses: {
              '200': {
                description: 'Success'
              }
            }
          }
        }
      }
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      const server = (proxy as any).server
      const listToolsHandler = server.setRequestHandler.mock.calls[0].filter((x: unknown) => typeof x === 'function')[0]
      const result = await listToolsHandler()

      // When tools are generated, names should be truncated
      if (result.tools && result.tools.length > 0) {
        expect(result.tools[0].name.length).toBeLessThanOrEqual(64)
      }
    })
  })

  describe('callTool handler', () => {
    beforeEach(() => {
      // Set up a workspace for callTool tests
      const testWorkspace = { name: 'default', token: 'test-token', envVar: 'NOTION_TOKEN' }
      mockLoadWorkspaceConfig.mockReturnValue({
        workspaces: new Map([['default', testWorkspace]]),
        defaultWorkspace: 'default',
      })
      mockGetWorkspace.mockReturnValue(testWorkspace)
      mockGetWorkspaceHeaders.mockReturnValue({
        'Authorization': 'Bearer test-token',
        'Notion-Version': '2025-09-03'
      })
    })

    it('should execute operation and return formatted response', async () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)

      const mockResponse = {
        data: { message: 'success' },
        status: 200,
        headers: new Headers({
          'content-type': 'application/json',
        }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-getTest': {
          operationId: 'getTest',
          responses: { '200': { description: 'Success' } },
          method: 'get',
          path: '/test',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      const result = await callToolHandler({
        params: {
          name: 'API-getTest',
          arguments: {},
        },
      })

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify({ message: 'success' }),
          },
        ],
      })
    })

    it('should send the initialized MCP client name and version as headers', async () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: {},
        status: 200,
        headers: new Headers(),
      })
      const operation = {
        operationId: 'getTest',
        responses: { '200': { description: 'Success' } },
        method: 'get',
        path: '/test',
      }
      ;(proxy as any).openApiLookup = { 'API-getTest': operation }

      const server = (proxy as any).server
      server.getClientVersion.mockReturnValue({ name: 'claude-code', version: '2.1.0' })
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      await callToolHandler({ params: { name: 'API-getTest', arguments: {} } })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(operation, {}, {
        'X-Notion-Mcp-Client-Name': 'claude-code',
        'X-Notion-Mcp-Client-Version': '2.1.0',
      })
    })

    it('should throw error for non-existent operation', async () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      // Non-existent method throws an error
      await expect(callToolHandler({
        params: {
          name: 'nonExistentMethod',
          arguments: {},
        },
      })).rejects.toThrow('Method nonExistentMethod not found')
    })

    it('should handle tool names exceeding 64 characters', async () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)

      const mockResponse = {
        data: { message: 'success' },
        status: 200,
        headers: new Headers({
          'content-type': 'application/json'
        })
      };
      (HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse);

      const longToolName = 'a'.repeat(65)
      const truncatedToolName = longToolName.slice(0, 64)
      ;(proxy as any).openApiLookup = {
        [truncatedToolName]: {
          operationId: longToolName,
          responses: { '200': { description: 'Success' } },
          method: 'get',
          path: '/test'
        }
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      const result = await callToolHandler({
        params: {
          name: truncatedToolName,
          arguments: {}
        }
      })

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify({ message: 'success' })
          }
        ]
      })
    })
  })

  describe('getContentType', () => {
    it('should return correct content type for different headers', () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      const getContentType = (proxy as any).getContentType.bind(proxy)

      expect(getContentType(new Headers({ 'content-type': 'text/plain' }))).toBe('text')
      expect(getContentType(new Headers({ 'content-type': 'application/json' }))).toBe('text')
      expect(getContentType(new Headers({ 'content-type': 'image/jpeg' }))).toBe('image')
      expect(getContentType(new Headers({ 'content-type': 'application/octet-stream' }))).toBe('binary')
      expect(getContentType(new Headers())).toBe('binary')
    })
  })

  describe('parseHeadersFromEnv (legacy fallback)', () => {
    it('should parse valid JSON headers from OPENAPI_MCP_HEADERS', () => {
      process.env.OPENAPI_MCP_HEADERS = JSON.stringify({
        Authorization: 'Bearer token123',
        'X-Custom-Header': 'test',
      })

      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)

      expect(HttpClient).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: {
            Authorization: 'Bearer token123',
            'X-Custom-Header': 'test',
          },
        }),
        expect.anything(),
      )
    })

    it('should not create HttpClient when no env vars are set', () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      expect(HttpClient).not.toHaveBeenCalled()
    })

    it('should warn on invalid JSON in OPENAPI_MCP_HEADERS', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      process.env.OPENAPI_MCP_HEADERS = 'invalid json'

      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)

      expect(consoleSpy).toHaveBeenCalledWith('Failed to parse OPENAPI_MCP_HEADERS environment variable:', expect.any(Error))
      consoleSpy.mockRestore()
    })

    it('should warn on non-object JSON in OPENAPI_MCP_HEADERS', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      process.env.OPENAPI_MCP_HEADERS = '"string"'

      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)

      expect(consoleSpy).toHaveBeenCalledWith('OPENAPI_MCP_HEADERS environment variable must be a JSON object, got:', 'string')
      consoleSpy.mockRestore()
    })

    it('should use NOTION_TOKEN when OPENAPI_MCP_HEADERS is not set', () => {
      process.env.NOTION_TOKEN = 'ntn_test_token_123'

      const proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      // Notion-Version is no longer hardcoded here; it is sourced per-operation
      // from the OpenAPI spec by HttpClient.
      expect(HttpClient).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: {
            'Authorization': 'Bearer ntn_test_token_123',
          },
        }),
        expect.anything(),
      )
    })

    it('should use NOTION_TOKEN when OPENAPI_MCP_HEADERS is empty object', () => {
      process.env.OPENAPI_MCP_HEADERS = '{}'
      process.env.NOTION_TOKEN = 'ntn_test_token_123'

      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)

      expect(HttpClient).toHaveBeenCalledWith(
        expect.objectContaining({
          // Notion-Version is deliberately absent: upstream stopped hardcoding
          // it in the legacy env path and now sources it per-operation from the
          // OpenAPI spec inside HttpClient.
          headers: {
            'Authorization': 'Bearer ntn_test_token_123',
          },
        }),
        expect.anything(),
      )
    })

    // Note: When NOTION_TOKEN is set, workspace config uses it directly,
    // OPENAPI_MCP_HEADERS is only a fallback when no workspace tokens exist
    it('should use OPENAPI_MCP_HEADERS only when NOTION_TOKEN is not set', () => {
      process.env.OPENAPI_MCP_HEADERS = JSON.stringify({
        Authorization: 'Bearer custom_token',
        'Custom-Header': 'custom_value',
      })
      // No NOTION_TOKEN set

      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)

      expect(HttpClient).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: {
            Authorization: 'Bearer custom_token',
            'Custom-Header': 'custom_value',
          },
        }),
        expect.anything(),
      )
    })

    it('constructs NO client when neither OPENAPI_MCP_HEADERS nor NOTION_TOKEN are set', () => {
      // Upstream asserts HttpClient is called with `headers: {}` here. This fork
      // deliberately differs: with no workspace tokens and no legacy env vars it
      // builds no client at all and warns, rather than creating one that would
      // 401 on every call. Kept as a real assertion of our behaviour instead of
      // importing a test that must fail.
      delete process.env.OPENAPI_MCP_HEADERS
      delete process.env.NOTION_TOKEN
      for (const key of Object.keys(process.env)) {
        if (key.startsWith('NOTION_TOKEN_')) delete process.env[key]
      }
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      new MCPProxy('test-proxy', mockOpenApiSpec)

      expect(HttpClient).not.toHaveBeenCalled()
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('No Notion tokens configured'),
      )
      consoleSpy.mockRestore()
    })
  })

  describe('connect', () => {
    it('should connect to transport', async () => {
      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      const mockTransport = {} as Transport
      await proxy.connect(mockTransport)

      const server = (proxy as any).server
      expect(server.connect).toHaveBeenCalledWith(mockTransport)
    })
  })

  describe('string-encoded object params deserialized in handler (issue #208)', () => {
    let callToolHandler: Function

    beforeEach(() => {
      // Construct our own proxy, with a workspace. This block used to read
      // whatever `proxy` a previous test happened to leave behind, and the
      // outer beforeEach's vi.clearAllMocks() had already wiped that
      // instance's recorded setRequestHandler calls — so handlers[1] was
      // undefined and every test here died with "callToolHandler is not a
      // function". The outer beforeEach also mocks an EMPTY workspace, so a
      // proxy built from it has no HttpClient and callTool returns before
      // reaching executeOperation. Both pre-existing; neither is related to
      // the upstream merge.
      const testWorkspace = { name: 'default', token: 'test-token', envVar: 'NOTION_TOKEN' }
      mockLoadWorkspaceConfig.mockReturnValue({
        workspaces: new Map([['default', testWorkspace]]),
        defaultWorkspace: 'default',
      })
      mockGetWorkspace.mockReturnValue(testWorkspace)
      mockGetWorkspaceHeaders.mockReturnValue({
        'Authorization': 'Bearer test-token',
        'Notion-Version': '2026-03-11'
      })

      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls
        .flatMap((x: unknown[]) => x)
        .filter((x: unknown) => typeof x === 'function')
      callToolHandler = handlers[1]
    })

    it('should handle notion-create-a-page parent provided as a JSON string', async () => {
      const mockResponse = {
        data: { id: 'new-page-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'notion-create-a-page': {
          operationId: 'notion-create-a-page',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/pages',
        },
      }

      // Claude Desktop ≥ v1.1.3189 sends object params as JSON strings
      const parentAsString = JSON.stringify({ database_id: 'abc123' })

      // Should not throw in this handler-level test
      await expect(
        callToolHandler({
          params: {
            name: 'notion-create-a-page',
            arguments: { parent: parentAsString },
          },
        }),
      ).resolves.toBeDefined()

      // deserializeParams should have converted it back to an object
      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          parent: { database_id: 'abc123' },
        }),
        {},
      )
    })

    it('should still work when notion-create-a-page parent is already an object (backward compatible)', async () => {
      const mockResponse = {
        data: { id: 'new-page-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'notion-create-a-page': {
          operationId: 'notion-create-a-page',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/pages',
        },
      }

      await expect(
        callToolHandler({
          params: {
            name: 'notion-create-a-page',
            arguments: { parent: { database_id: 'abc123' } },
          },
        }),
      ).resolves.toBeDefined()

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          parent: { database_id: 'abc123' },
        }),
        {},
      )
    })

    it('should handle notion-update-page data provided as a JSON string', async () => {
      const mockResponse = {
        data: { id: 'updated-page-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'notion-update-page': {
          operationId: 'notion-update-page',
          responses: { '200': { description: 'Success' } },
          method: 'patch',
          path: '/pages/{page_id}',
        },
      }

      const dataAsString = JSON.stringify({ properties: { Status: { select: { name: 'Done' } } } })

      await expect(
        callToolHandler({
          params: {
            name: 'notion-update-page',
            arguments: { data: dataAsString },
          },
        }),
      ).resolves.toBeDefined()

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: { properties: { Status: { select: { name: 'Done' } } } },
        }),
        {},
      )
    })

    it('should call deserializeParams and convert string to object before executeOperation', async () => {
      const mockResponse = {
        data: { success: true },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'notion-move-pages': {
          operationId: 'notion-move-pages',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/pages/move',
        },
      }

      const newParentAsString = JSON.stringify({ page_id: 'parent-page-id' })

      await callToolHandler({
        params: {
          name: 'notion-move-pages',
          arguments: { new_parent: newParentAsString },
        },
      })

      // Verify executeOperation received the deserialized object, not the string
      const callArgs = (HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mock.calls[0]
      const passedParams = callArgs[1]
      expect(typeof passedParams.new_parent).not.toBe('string')
      expect(passedParams.new_parent).toEqual({ page_id: 'parent-page-id' })
    })
  })

  describe('double-serialization fix (issue #176)', () => {
    beforeEach(() => {
      // Set up a workspace for these tests
      const testWorkspace = { name: 'default', token: 'test-token', envVar: 'NOTION_TOKEN' }
      mockLoadWorkspaceConfig.mockReturnValue({
        workspaces: new Map([['default', testWorkspace]]),
        defaultWorkspace: 'default',
      })
      mockGetWorkspace.mockReturnValue(testWorkspace)
      mockGetWorkspaceHeaders.mockReturnValue({
        'Authorization': 'Bearer test-token',
        'Notion-Version': '2025-09-03'
      })

      proxy = new MCPProxy('test-proxy', mockOpenApiSpec)
    })

    it('should deserialize stringified JSON object parameters', async () => {
      const mockResponse = {
        data: { message: 'success' },
        status: 200,
        headers: new Headers({
          'content-type': 'application/json',
        }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-updatePage': {
          operationId: 'updatePage',
          responses: { '200': { description: 'Success' } },
          method: 'patch',
          path: '/pages/{page_id}',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      // Simulate double-serialized parameters (the bug from issue #176)
      const stringifiedData = JSON.stringify({
        page_id: 'test-page-id',
        command: 'update_properties',
        properties: { Status: 'Done' },
      })

      await callToolHandler({
        params: {
          name: 'API-updatePage',
          arguments: {
            data: stringifiedData,
          },
        },
      })

      // Verify that the parameters were deserialized before being passed to executeOperation
      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        {
          data: {
            page_id: 'test-page-id',
            command: 'update_properties',
            properties: { Status: 'Done' },
          },
        },
        {},
      )
    })

    it('should handle nested stringified JSON parameters', async () => {
      const mockResponse = {
        data: { success: true },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-createPage': {
          operationId: 'createPage',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/pages',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      // Nested stringified object
      const nestedData = JSON.stringify({
        parent: JSON.stringify({ page_id: 'parent-page-id' }),
      })

      await callToolHandler({
        params: {
          name: 'API-createPage',
          arguments: {
            data: nestedData,
          },
        },
      })

      // Verify nested objects were also deserialized
      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        {
          data: {
            parent: { page_id: 'parent-page-id' },
          },
        },
        {},
      )
    })

    it('should deserialize JSON string items within an array parameter', async () => {
      const mockResponse = {
        data: { id: 'new-page-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-appendBlockChildren': {
          operationId: 'appendBlockChildren',
          responses: { '200': { description: 'Success' } },
          method: 'patch',
          path: '/blocks/{block_id}/children',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      // Claude Desktop sends each array item as a JSON string
      const block1 = JSON.stringify({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Hello' } }] } })
      const block2 = JSON.stringify({ object: 'block', type: 'heading_1', heading_1: { rich_text: [{ type: 'text', text: { content: 'Title' } }] } })

      await callToolHandler({
        params: {
          name: 'API-appendBlockChildren',
          arguments: {
            children: [block1, block2],
          },
        },
      })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        {
          children: [
            { object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Hello' } }] } },
            { object: 'block', type: 'heading_1', heading_1: { rich_text: [{ type: 'text', text: { content: 'Title' } }] } },
          ],
        },
        {},
      )
    })

    it('should pass through an array of proper objects unchanged', async () => {
      const mockResponse = {
        data: { id: 'new-page-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-appendBlockChildren': {
          operationId: 'appendBlockChildren',
          responses: { '200': { description: 'Success' } },
          method: 'patch',
          path: '/blocks/{block_id}/children',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      const block1 = { object: 'block', type: 'paragraph' }
      const block2 = { object: 'block', type: 'heading_1' }

      await callToolHandler({
        params: {
          name: 'API-appendBlockChildren',
          arguments: {
            children: [block1, block2],
          },
        },
      })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        { children: [block1, block2] },
        {},
      )
    })

    it('should handle a mixed array with both string items and object items', async () => {
      const mockResponse = {
        data: { success: true },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-appendBlockChildren': {
          operationId: 'appendBlockChildren',
          responses: { '200': { description: 'Success' } },
          method: 'patch',
          path: '/blocks/{block_id}/children',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      const blockAsString = JSON.stringify({ object: 'block', type: 'paragraph' })
      const blockAsObject = { object: 'block', type: 'heading_1' }

      await callToolHandler({
        params: {
          name: 'API-appendBlockChildren',
          arguments: {
            children: [blockAsString, blockAsObject],
          },
        },
      })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        {
          children: [
            { object: 'block', type: 'paragraph' },
            { object: 'block', type: 'heading_1' },
          ],
        },
        {},
      )
    })

    it('should preserve non-JSON string items within arrays', async () => {
      const mockResponse = {
        data: { success: true },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-search': {
          operationId: 'search',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/search',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      await callToolHandler({
        params: {
          name: 'API-search',
          arguments: {
            tags: ['hello', 'world', '{ not valid json }'],
          },
        },
      })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        { tags: ['hello', 'world', '{ not valid json }'] },
        {},
      )
    })

    it('should preserve non-JSON string parameters', async () => {
      const mockResponse = {
        data: { success: true },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-search': {
          operationId: 'search',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/search',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      await callToolHandler({
        params: {
          name: 'API-search',
          arguments: {
            query: 'hello world', // Regular string, should NOT be parsed
            filter: '{ not valid json }', // Looks like JSON but isn't valid
          },
        },
      })

      // Verify that non-JSON strings are preserved as-is
      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        {
          query: 'hello world',
          filter: '{ not valid json }',
        },
        {},
      )
    })

    it('should handle API-create-a-comment parent provided as a JSON string', async () => {
      const mockResponse = {
        data: { id: 'new-comment-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-create-a-comment': {
          operationId: 'create-a-comment',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/comments',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      // Some clients double-encode `parent` as a JSON string. Forwarding that to
      // the Notion API makes it throw on `"block_id" in <string>` and return a
      // 500, so deserialize it back to an object first.
      const parentAsString = JSON.stringify({ page_id: '3870bb29-1a64-816b-8641-c87ca28062d0' })

      await expect(
        callToolHandler({
          params: {
            name: 'API-create-a-comment',
            arguments: {
              parent: parentAsString,
              rich_text: [{ text: { content: 'Hello' } }],
            },
          },
        }),
      ).resolves.toBeDefined()

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          parent: { page_id: '3870bb29-1a64-816b-8641-c87ca28062d0' },
        }),
        {},
      )
    })

    it('should deserialize a stringified object nested inside an array element object', async () => {
      const mockResponse = {
        data: { id: 'new-page-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-appendBlockChildren': {
          operationId: 'appendBlockChildren',
          responses: { '200': { description: 'Success' } },
          method: 'patch',
          path: '/blocks/{block_id}/children',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      // The array element is a real object, but one of its properties is itself
      // a stringified object. The previous shallow array handling left this as a
      // string; the uniform recursive walk now normalizes it.
      const children = [
        {
          object: 'block',
          type: 'paragraph',
          paragraph: JSON.stringify({ rich_text: [{ type: 'text', text: { content: 'Hello' } }] }),
        },
      ]

      await callToolHandler({
        params: {
          name: 'API-appendBlockChildren',
          arguments: { children },
        },
      })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        {
          children: [
            {
              object: 'block',
              type: 'paragraph',
              paragraph: { rich_text: [{ type: 'text', text: { content: 'Hello' } }] },
            },
          ],
        },
        {},
      )
    })

    it('should deserialize a double-stringified parent', async () => {
      const mockResponse = {
        data: { id: 'new-comment-id' },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-create-a-comment': {
          operationId: 'create-a-comment',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/comments',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      // A client that serialized `parent` twice: JSON.stringify(JSON.stringify(parent)).
      const doubleEncodedParent = JSON.stringify(JSON.stringify({ page_id: '3870bb29-1a64-816b-8641-c87ca28062d0' }))

      await callToolHandler({
        params: {
          name: 'API-create-a-comment',
          arguments: {
            parent: doubleEncodedParent,
            rich_text: [{ text: { content: 'Hello' } }],
          },
        },
      })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          parent: { page_id: '3870bb29-1a64-816b-8641-c87ca28062d0' },
        }),
        {},
      )
    })

    it('should not coerce scalar or quoted-scalar string params', async () => {
      const mockResponse = {
        data: { success: true },
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }
      ;(HttpClient.prototype.executeOperation as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse)

      ;(proxy as any).openApiLookup = {
        'API-search': {
          operationId: 'search',
          responses: { '200': { description: 'Success' } },
          method: 'post',
          path: '/search',
        },
      }

      const server = (proxy as any).server
      const handlers = server.setRequestHandler.mock.calls.flatMap((x: unknown[]) => x).filter((x: unknown) => typeof x === 'function')
      const callToolHandler = handlers[1]

      await callToolHandler({
        params: {
          name: 'API-search',
          arguments: {
            // Looks like JSON scalars, but the schema wants strings: keep as-is
            // rather than coercing to number/boolean or unwrapping the quotes.
            count: '123',
            flag: 'true',
            quoted: '"hello"',
          },
        },
      })

      expect(HttpClient.prototype.executeOperation).toHaveBeenCalledWith(
        expect.anything(),
        { count: '123', flag: 'true', quoted: '"hello"' },
        {},
      )
    })
  })
})
