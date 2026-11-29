package com.tencent.morefun.framework.apf.core.facade
{
    import fixture.FakeModels;
    import flash.events.EventDispatcher;
    public final class Facade
    {
        private static const value:Facade = new Facade();
        public var commandManager:EventDispatcher = new EventDispatcher();
        public var model:FakeModels = new FakeModels();
        public var pluginManager:FakeModels = new FakeModels();
        public static function getInstance():Facade { return value; }
    }
}
