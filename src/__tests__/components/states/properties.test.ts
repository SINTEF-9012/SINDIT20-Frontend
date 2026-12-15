import { describe, it, vi, expect, beforeEach } from 'vitest';
import { Properties } from '$lib/components/states/properties.svelte';
import type { PropertyNodeType, NodeUri } from '$lib/types';

// Mock Toast State
vi.mock('$lib/components/states/toast-state.svelte', () => {
	return {
		getToastState: vi.fn().mockReturnValue({
			add: vi.fn(),
			destroy: vi.fn()
		})
	};
});

const node1 = {
	propertyName: 'Test1',
	description: 'Description1',
	propertyDataType: { uri: 'http://www.w3.org/2001/XMLSchema#string1' },
	propertyUnit: { uri: 'http://www.w3.org/2001/XMLSchema#string1' },
	propertyValue: 'Test1'
};
const node2 = {
	propertyName: 'Test2',
	description: 'Description2',
	propertyDataType: { uri: 'http://www.w3.org/2001/XMLSchema#string2' },
	propertyUnit: { uri: 'http://www.w3.org/2001/XMLSchema#string2' },
	propertyValue: 'Test2'
};
const node3 = {
	propertyName: 'Test3',
	propertyDescription: 'Test Description', // Changed from description to propertyDescription!!!
	propertyDataType: { uri: 'http://www.w3.org/2001/XMLSchema#string' },
	propertyUnit: { uri: 'http://www.w3.org/2001/XMLSchema#string' },
	propertyValue: 'Test3',
	streamingTopic: 'topic/test',
	streamingPath: 'tmp',
	propertyConnection: { uri: 'http://www.w3.org/2001/XMLSchema#string' }
};

describe('Properties State', () => {
	let propertiesState = new Properties();

	beforeEach(() => {
		propertiesState.destroy();
		propertiesState = new Properties();
	});

	it('should initialize with an empty array', () => {
		expect(propertiesState.getAllProperties()).toEqual([]);
	});

	it('should get properties by list of ids', () => {
		const propertyNodeType: PropertyNodeType = 'AbstractAssetProperty';
		propertiesState.addPropertyNode(propertyNodeType, node1);
		propertiesState.addPropertyNode(propertyNodeType, node2);
		const properties = propertiesState.getAllProperties();
		expect(properties).toBeDefined();
		expect(properties).to.have.length(2);
		const propertyIds: NodeUri[] = [];
		properties.forEach((property) => {
			propertyIds.push({ uri: property.id });
		});
		const propertiesById = propertiesState.getProperties(propertyIds);
		expect(propertiesById).toBeDefined();
		expect(propertiesById).to.have.length(2);
		expect(propertiesById[0]).to.have.property('propertyName', node1.propertyName);
		expect(propertiesById[0]).to.have.property('nodeType', propertyNodeType);
		expect(propertiesById[1]).to.have.property('propertyName', node2.propertyName);
	});

	it('should add a new AbstractAssetProperty', () => {
		const propertyNodeType: PropertyNodeType = 'AbstractAssetProperty';
		propertiesState.addPropertyNode(propertyNodeType, node1);
		const properties = propertiesState.getAllProperties();
		expect(properties).toBeDefined();
		expect(properties).to.have.length(1);
		expect(properties[0]).to.have.property('propertyName', node1.propertyName);
		expect(properties[0]).to.have.property('description', node1.description);
		expect(properties[0]).to.have.property('propertyValue', node1.propertyValue);
		expect(properties[0]).to.have.property('nodeType', propertyNodeType);
	});

	it('should add a new StreamingProperty', () => {
		const propertyNodeType: PropertyNodeType = 'StreamingProperty';
		propertiesState.addPropertyNode(propertyNodeType, node3);
		const properties = propertiesState.getAllProperties();
		expect(properties).toBeDefined();
		expect(properties).to.have.length(1);
		expect(properties[0]).to.have.property('propertyName', node3.propertyName);
		expect(properties[0]).to.have.property('description', node3.propertyDescription);
		expect(properties[0]).to.have.property('propertyValue', node3.propertyValue);
		expect(properties[0]).to.have.property('nodeType', propertyNodeType);
	});

	it('keeps the semantic id of loaded generic, streaming and S3 properties', () => {
		const semanticID = { uri: 'urn:example:speed' };
		propertiesState.addPropertyNode('AbstractAssetProperty', {
			...node1,
			uri: 'http://ws/speed',
			propertySemanticID: semanticID
		});
		propertiesState.addPropertyNode('StreamingProperty', {
			...node3,
			uri: 'http://ws/level',
			propertySemanticID: semanticID
		});
		propertiesState.addPropertyNode('S3ObjectProperty', {
			uri: 'http://ws/report',
			propertyName: 'Report',
			bucket: 'b',
			key: 'k',
			propertySemanticID: 'urn:example:report'
		});
		propertiesState.addPropertyNode('AbstractAssetProperty', { ...node2, uri: 'http://ws/plain' });

		const byId = Object.fromEntries(
			propertiesState.getAllProperties().map((p) => [p.id, p.propertySemanticID])
		);
		expect(byId).toEqual({
			'http://ws/speed': semanticID,
			'http://ws/level': semanticID,
			'http://ws/report': 'urn:example:report',
			'http://ws/plain': undefined
		});
		expect(propertiesState.getAllProperties()[3]).not.toHaveProperty('propertySemanticID');
	});

	// F6.4: the backend leaves out every property field without a value; only the URI is sure.
	it('loads properties of every type that have nothing but a URI', () => {
		const types: PropertyNodeType[] = [
			'AbstractAssetProperty',
			'StreamingProperty',
			'DatabaseProperty',
			'TimeseriesProperty',
			'S3ObjectProperty',
			'PropertyCollection'
		];
		types.forEach((type) =>
			expect(() =>
				propertiesState.addPropertyNode(type, { uri: `http://ws/${type}` })
			).not.toThrow()
		);

		const byType = Object.fromEntries(
			propertiesState.getAllProperties().map((p) => [p.nodeType, p])
		);
		expect(Object.keys(byType)).toEqual(types);
		for (const property of Object.values(byType)) {
			expect(property.propertyName).toContain(property.nodeType);
			expect(property.description).toBe('');
		}
		expect(byType.AbstractAssetProperty).toMatchObject({
			propertyValue: '',
			propertyDataType: { uri: '' },
			propertyUnit: { uri: '' }
		});
		expect(byType.StreamingProperty).toMatchObject({ streamingTopic: '', streamingPath: '' });
		expect(byType.S3ObjectProperty).toMatchObject({ bucket: '', key: '' });
		expect(byType.PropertyCollection).toMatchObject({ collectionProperties: [] });
		expect(byType.StreamingProperty).not.toHaveProperty('propertyConnection');
	});

	// F10.4: the backend takes a data type and unit as a plain string literal too
	it('reads a loaded data type and unit given as a plain string or as { uri }', () => {
		const types: PropertyNodeType[] = [
			'AbstractAssetProperty',
			'StreamingProperty',
			'DatabaseProperty',
			'TimeseriesProperty',
			'S3ObjectProperty',
			'PropertyCollection'
		];
		types.forEach((type) => {
			propertiesState.addPropertyNode(type, {
				uri: `http://ws/${type}-string`,
				propertyDataType: 'urn:example:type:double',
				propertyUnit: 'urn:example:unit:nm'
			});
			propertiesState.addPropertyNode(type, {
				uri: `http://ws/${type}-uri`,
				propertyDataType: { uri: 'urn:example:type:float' },
				propertyUnit: { uri: 'urn:example:unit:bar' }
			});
		});

		const loaded = propertiesState.getAllProperties();
		expect(loaded).toHaveLength(12);
		for (const property of loaded) {
			const plain = property.id.endsWith('-string');
			expect(property).toMatchObject({
				propertyDataType: { uri: plain ? 'urn:example:type:double' : 'urn:example:type:float' },
				propertyUnit: { uri: plain ? 'urn:example:unit:nm' : 'urn:example:unit:bar' }
			});
		}
	});

	it('leaves a loaded collection without data type and unit when it has none', () => {
		propertiesState.addPropertyNode('PropertyCollection', { uri: 'http://ws/set' });
		const [set] = propertiesState.getAllProperties();
		expect(set).not.toHaveProperty('propertyDataType');
		expect(set).not.toHaveProperty('propertyUnit');
	});

	it('takes the description of a loaded property from the field the backend sends', () => {
		propertiesState.addPropertyNode('AbstractAssetProperty', {
			uri: 'http://ws/speed',
			propertyDescription: 'Shaft speed'
		});
		propertiesState.addPropertyNode('S3ObjectProperty', {
			uri: 'http://ws/report',
			propertyDescription: 'Monthly report'
		});

		expect(propertiesState.getAllProperties().map((p) => p.description)).toEqual([
			'Shaft speed',
			'Monthly report'
		]);
	});
});
