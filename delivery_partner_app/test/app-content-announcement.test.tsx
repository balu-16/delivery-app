/// <reference types="jest" />
import { act, render, screen } from '@testing-library/react-native';
import { LivePartner } from '../src/screens/LivePartner';
import { riderApi, type AppContentItem, type Application, type RiderStatus } from '../src/api';

// Mirrors the pull-refresh LivePartner harness; adds the app-content read.
jest.mock('../src/api', () => ({
  ApiError: class ApiError extends Error {}, UploadError: class UploadError extends Error {},
  apiBase: () => 'http://api.invalid',
  riderApi:{application:jest.fn(),onboardingStores:jest.fn(),status:jest.fn(),offers:jest.fn(),activeTasks:jest.fn(),task:jest.fn(),history:jest.fn(),dashboard:jest.fn(),earnings:jest.fn(),cash:jest.fn(),notifications:jest.fn(),readNotifications:jest.fn(),accept:jest.fn(),decline:jest.fn(),taskAction:jest.fn(),heartbeat:jest.fn(),break:jest.fn(),tickets:jest.fn(),ticket:jest.fn(),createTicket:jest.fn(),ticketMessage:jest.fn(),appContent:jest.fn()},
}));
jest.mock('../src/components/Brand', () => ({ Brand:() => null }));
jest.mock('../src/actions', () => ({performAction:jest.fn()}));
jest.mock('../src/components/Ui', () => {
  const React=require('react'), native=require('react-native');
  return {
    Text:native.Text, Card:({children}:{children:React.ReactNode}) => React.createElement(native.View,null,children),
    Button:({label,onPress,disabled}:{label:string;onPress:()=>void;disabled?:boolean}) => React.createElement(native.Pressable,{onPress,disabled,accessibilityRole:'button'},React.createElement(native.Text,null,label)),
    PageTitle:({title}:{title:string}) => React.createElement(native.Text,null,title), IconBox:() => null, IconButton:() => null,
  };
});
jest.mock('../src/files', () => ({uploadDocument:jest.fn(),restoreDocumentUploads:jest.fn().mockResolvedValue([])}));
jest.mock('../src/push', () => ({usePush:() => ({status:'unsupported',message:''}),startPush:() => () => {},enablePush:jest.fn(),unregisterPush:jest.fn()}));
jest.mock('../src/realtime', () => ({startRiderRealtime:() => () => {}}));
jest.mock('../src/store', () => ({useDemo:(selector:(value:unknown)=>unknown) => selector({language:'en',setLanguage:jest.fn()})}));
jest.mock('../src/tracking', () => ({reconcileTracking:async () => false,stopTracking:jest.fn(),startShift:jest.fn(),endShift:jest.fn()}));
jest.mock('../src/screens/TaskDetail', () => ({TaskDetail:() => null}));
jest.mock('../src/screens/SupportScreen', () => ({SupportScreen:() => null}));
jest.mock('@expo/vector-icons', () => ({Ionicons:() => null}));
jest.mock('expo-image', () => ({Image:() => null}));
jest.mock('expo-linear-gradient', () => { const React=require('react'), {View}=require('react-native'); return {LinearGradient:({children}:{children:React.ReactNode}) => React.createElement(View,null,children)}; });
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets:() => ({top:0,bottom:0})}));
jest.mock('react-native/Libraries/Components/Switch/Switch', () => ({__esModule:true,default:'Switch'}));

const application = {userId:'rider',status:'APPROVED',vehicleType:null,vehicleNo:null,homeStoreId:null,homeStore:null,requiredDocuments:[],documents:[]} as Application;
const offline: RiderStatus = {status:{online:false,onBreak:false}} as RiderStatus;

function announcement(state: AppContentItem['state'], title: string): AppContentItem[] {
  return [
    { slot:'RIDER_HOME_ANNOUNCEMENT', state, locale: state === 'UNSET' ? null : 'en',
      title: state === 'VISIBLE' ? title : null, body: state === 'VISIBLE' ? `${title} body` : null,
      imageMediaId: null, imageUrl: null, destination: state === 'VISIBLE' ? '/support' : null,
      version: state === 'UNSET' ? null : 1 },
    { slot:'RIDER_HELP', state:'UNSET', locale:null, title:null, body:null,
      imageMediaId:null, imageUrl:null, destination:null, version:null },
  ];
}

async function renderHome() {
  await render(<LivePartner identity={{subject:'rider',name:'Rider',email:'rider@example.invalid'}} application={application} onSignOut={async () => {}} onAuthorizationChange={async () => {}} />);
  await act(async () => {});
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(riderApi.status).mockResolvedValue(offline);
  jest.mocked(riderApi.offers).mockResolvedValue({items:[]});
  jest.mocked(riderApi.activeTasks).mockResolvedValue({items:[],nextCursor:null});
  jest.mocked(riderApi.history).mockResolvedValue({items:[],nextCursor:null});
  jest.mocked(riderApi.dashboard).mockResolvedValue({todayDeliveries:0,todayEarningsPaise:'0'});
  jest.mocked(riderApi.earnings).mockResolvedValue({items:[],nextCursor:null});
  jest.mocked(riderApi.cash).mockResolvedValue({cashInHandPaise:'0',limitPaise:null});
  jest.mocked(riderApi.notifications).mockResolvedValue({items:[],nextCursor:null});
});

test('published rider announcement replaces the bundled banner', async () => {
  jest.mocked(riderApi.appContent).mockResolvedValue(announcement('VISIBLE', 'Rain alert'));
  await renderHome();
  expect(await screen.findByText('Rain alert')).toBeTruthy();
  expect(screen.queryByText(/Fresh from/)).toBeNull();
});

test('a disabled rider announcement is hidden instead of showing bundled copy', async () => {
  jest.mocked(riderApi.appContent).mockResolvedValue(announcement('DISABLED', 'Hidden'));
  await renderHome();
  expect(jest.mocked(riderApi.appContent)).toHaveBeenCalled();
  expect(screen.queryByText(/Fresh from/)).toBeNull();
  expect(screen.queryByText('Hidden')).toBeNull();
});

test('a failed announcement fetch falls back to the bundled banner', async () => {
  jest.mocked(riderApi.appContent).mockRejectedValue(new Error('Network down'));
  await renderHome();
  expect(await screen.findByText(/Fresh from/)).toBeTruthy();
});

test('an unset announcement falls back to the bundled banner', async () => {
  jest.mocked(riderApi.appContent).mockResolvedValue(announcement('UNSET', ''));
  await renderHome();
  expect(await screen.findByText(/Fresh from/)).toBeTruthy();
});
